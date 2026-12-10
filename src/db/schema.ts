import { desc, relations, sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { user } from "./auth-schema";

/**
 * Catalogue taxonomy. A row with `parentId === null` is a department
 * ("Accessories", "Women"); its children are the fine-grained categories
 * products hang off ("Bags", "Shoes"). One table keeps the tree open-ended.
 */
export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  parentId: integer("parent_id").references((): AnyPgColumn => categories.id),
});

export const products = pgTable(
  "products",
  {
    id: serial("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    /** Minor units, so 165000 is $1,650. Avoids float money. */
    priceCents: integer("price_cents").notNull(),
    categoryId: integer("category_id")
      .notNull()
      .references(() => categories.id),
    description: text("description").notNull(),
    /** Ordered bullet list shown under "Details". */
    details: text("details").array().notNull().default([]),
    /** `null` means the product has no size axis at all. */
    sizes: text("sizes").array(),
    /** Short merchandising label, e.g. "New". */
    tag: text("tag"),
    /** Single source of truth for stock; the three-state status is derived. */
    stockQuantity: integer("stock_quantity").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * When an admin last saved the product's details; the details form's
     * version check. Stock changes don't touch it, so a checkout can't make an
     * open edit look stale.
     */
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("products_stock_quantity_check", sql`${table.stockQuantity} >= 0`),
  ],
);

export const productImages = pgTable(
  "product_images",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    src: text("src").notNull(),
    alt: text("alt").notNull(),
    /** Intrinsic pixel size, so pages can reserve the right space. */
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** `0` is the listing thumbnail; the rest are extra angles. */
    position: integer("position").notNull().default(0),
  },
  (table) => [unique().on(table.productId, table.position)],
);

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  parent: one(categories, {
    fields: [categories.parentId],
    references: [categories.id],
    relationName: "categoryParent",
  }),
  children: many(categories, { relationName: "categoryParent" }),
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, {
    fields: [products.categoryId],
    references: [categories.id],
  }),
  images: many(productImages),
}));

export const productImagesRelations = relations(productImages, ({ one }) => ({
  product: one(products, {
    fields: [productImages.productId],
    references: [products.id],
  }),
}));

// ---------------------------------------------------------------------------
// Orders
//
// Our database is the source of truth for what was bought, at what price, and
// whether it is paid. Stripe only collects the payment: an order's status is
// changed solely by verified Stripe data (webhook events or a server-side
// session retrieve), never by anything the browser sends.
// ---------------------------------------------------------------------------

/**
 * Order lifecycle. Stock is reserved when the order is created (`pending`)
 * and returned exactly once when it ends without payment.
 *
 * - `pending`       Checkout Session open, stock reserved.
 * - `processing`    Stripe reports the Checkout Session complete, but payment
 *                   is not yet confirmed by a webhook event (or an async
 *                   method has not settled). Stock stays reserved.
 * - `paid`          Payment confirmed by Stripe. Terminal.
 * - `failed`        Async payment failed; stock returned.
 * - `expired`       Session expired (abandoned); stock returned.
 * - `cancelled`     Shopper backed out or started a new checkout; stock returned.
 * - `needs_review`  Stripe's data did not match the order (amount, currency),
 *                   or payment arrived after stock was returned. Manual check.
 *
 * Keep in sync with `orders_status_check` below.
 */
export const orderStatuses = [
  "pending",
  "processing",
  "paid",
  "failed",
  "expired",
  "cancelled",
  "needs_review",
] as const;
export type OrderStatus = (typeof orderStatuses)[number];

/** Stripe Checkout Session `payment_status`, as last reported by Stripe. */
export const stripePaymentStatuses = [
  "unpaid",
  "paid",
  "no_payment_required",
] as const;
export type StripePaymentStatus = (typeof stripePaymentStatuses)[number];

/** Shipping details copied from the completed Checkout Session. */
export type OrderShipping = {
  name: string;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
    country: string | null;
  };
};

export const orders = pgTable(
  "orders",
  {
    /** Random UUID; also sent to Stripe as `client_reference_id` and metadata. */
    id: text("id").primaryKey(),
    /**
     * The signed-in customer who placed it. `restrict`: an order is a
     * financial record, so deleting a user with orders must be deliberate.
     */
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    status: text("status").$type<OrderStatus>().notNull().default("pending"),
    /** ISO 4217, lower case, as Stripe uses it. */
    currency: text("currency").notNull().default("usd"),
    /** Minor units, computed from DB prices when stock was reserved. */
    subtotalCents: integer("subtotal_cents").notNull(),
    shippingCents: integer("shipping_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    /** Customer email at the time of the order. */
    email: text("email").notNull(),
    shipping: jsonb("shipping").$type<OrderShipping>(),

    /** Set right after the Checkout Session is created. */
    stripeCheckoutSessionId: text("stripe_checkout_session_id").unique(),
    /** Set from Stripe once the session completes. */
    stripePaymentIntentId: text("stripe_payment_intent_id").unique(),
    /** Stripe's own view of payment; `status` above is what we act on. */
    stripePaymentStatus: text(
      "stripe_payment_status",
    ).$type<StripePaymentStatus>(),

    /** Matches the Checkout Session's `expires_at`. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Guard so reserved stock is returned at most once. */
    stockReleasedAt: timestamp("stock_released_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      "orders_status_check",
      sql`${table.status} in ('pending', 'processing', 'paid', 'failed', 'expired', 'cancelled', 'needs_review')`,
    ),
    check(
      "orders_stripe_payment_status_check",
      sql`${table.stripePaymentStatus} is null or ${table.stripePaymentStatus} in ('unpaid', 'paid', 'no_payment_required')`,
    ),
    check("orders_currency_check", sql`${table.currency} ~ '^[a-z]{3}$'`),
    check(
      "orders_amounts_check",
      sql`${table.subtotalCents} >= 0 and ${table.shippingCents} >= 0 and ${table.totalCents} = ${table.subtotalCents} + ${table.shippingCents}`,
    ),
    // A paid order always records when and through which PaymentIntent.
    check(
      "orders_paid_check",
      sql`${table.status} <> 'paid' or (${table.paidAt} is not null and ${table.stripePaymentIntentId} is not null)`,
    ),
    // An order that ended without payment has handed its stock back.
    check(
      "orders_released_check",
      sql`${table.status} not in ('failed', 'expired', 'cancelled') or ${table.stockReleasedAt} is not null`,
    ),
    // At most one open checkout per customer; a new one supersedes the old.
    uniqueIndex("orders_one_pending_per_user")
      .on(table.userId)
      .where(sql`${table.status} = 'pending'`),
    index("orders_user_created_idx").on(table.userId, desc(table.createdAt)),
    // Sweep of open orders whose webhook may have been missed.
    index("orders_open_expires_idx")
      .on(table.expiresAt)
      .where(sql`${table.status} in ('pending', 'processing')`),
  ],
);

/** What was bought: a snapshot, so later catalogue edits never change it. */
export const orderItems = pgTable(
  "order_items",
  {
    id: serial("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** Null once the product is deleted; the snapshot below survives. */
    productId: integer("product_id").references(() => products.id, {
      onDelete: "set null",
    }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    /** `null` for products without a size axis. */
    size: text("size"),
    unitPriceCents: integer("unit_price_cents").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotalCents: integer("line_total_cents").notNull(),
  },
  (table) => [
    check("order_items_quantity_check", sql`${table.quantity} > 0`),
    check(
      "order_items_amounts_check",
      sql`${table.unitPriceCents} >= 0 and ${table.lineTotalCents} = ${table.unitPriceCents} * ${table.quantity}`,
    ),
    // One line per product + size; NULLS NOT DISTINCT so sizeless products
    // can't be listed twice either.
    unique("order_items_order_line_unique")
      .on(table.orderId, table.slug, table.size)
      .nullsNotDistinct(),
    index("order_items_product_idx").on(table.productId),
  ],
);

/**
 * Stripe webhook events already applied. Inserted in the same transaction as
 * the order change it causes, so a redelivered event is a no-op and a failed
 * one is retried from scratch.
 */
export const stripeEvents = pgTable("stripe_events", {
  /** Stripe event id, `evt_…`. */
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Why stock changed. Keep in sync with `stock_movements_reason_check`. */
export const stockMovementReasons = [
  "admin_set",
  "admin_adjust",
  "reserve",
  "release",
] as const;
export type StockMovementReason = (typeof stockMovementReasons)[number];

/**
 * Append-only log of every change to `products.stock_quantity`, written in
 * the same transaction as the change. `products.stock_quantity` stays the
 * source of truth; this records how it got there and who or what moved it.
 * Rows survive the product, order or admin being deleted (`set null`).
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id").references(() => products.id, {
      onDelete: "set null",
    }),
    /** Units added (positive) or removed (negative). Never 0. */
    delta: integer("delta").notNull(),
    /** `stock_quantity` right after this change. */
    quantityAfter: integer("quantity_after").notNull(),
    reason: text("reason").$type<StockMovementReason>().notNull(),
    /** The order that reserved or returned the stock. */
    orderId: text("order_id").references(() => orders.id, {
      onDelete: "set null",
    }),
    /** The admin who set or adjusted it. */
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    /** Admin's reason, e.g. "Supplier delivery #4411". */
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "stock_movements_reason_check",
      sql`${table.reason} in ('admin_set', 'admin_adjust', 'reserve', 'release')`,
    ),
    check("stock_movements_delta_check", sql`${table.delta} <> 0`),
    check(
      "stock_movements_quantity_after_check",
      sql`${table.quantityAfter} >= 0`,
    ),
    index("stock_movements_product_created_idx").on(
      table.productId,
      desc(table.createdAt),
    ),
  ],
);

export const stockMovementsRelations = relations(stockMovements, ({ one }) => ({
  product: one(products, {
    fields: [stockMovements.productId],
    references: [products.id],
  }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(user, { fields: [orders.userId], references: [user.id] }),
  items: many(orderItems),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderItems.productId],
    references: [products.id],
  }),
}));

// Better Auth tables live in their own generated file.
export * from "./auth-schema";
