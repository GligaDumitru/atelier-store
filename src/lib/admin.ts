// Database reads and writes for the admin area. Callers (admin pages and
// server actions) must have called `requireAdmin` first; nothing here checks
// the session.
//
// Nothing here is `use cache`d: admins must see current prices and stock, the
// same reason `getCartProducts` bypasses the catalogue cache. Inputs arrive
// already validated by `src/lib/admin-core.ts`; the rules that need the
// database (leaf category, unique slug, concurrent edits) are enforced here.

import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  isNotNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { isUniqueViolation } from "@/db/errors";
import {
  categories,
  orderItems,
  orders,
  productImages,
  products,
  stockMovements,
  type StockMovementReason,
} from "@/db/schema";
import { withTransaction, type Tx } from "@/db/tx";
import {
  PRODUCT_LIMITS,
  toContainsPattern,
  type NewProductInput,
  type ProductImageInput,
  type ProductInput,
  type StockChange,
  type StockFilter,
} from "@/lib/admin-core";
import { takePage } from "@/lib/orders-core";
import { LOW_STOCK_AT } from "@/lib/stock";

export const ADMIN_PRODUCTS_PAGE_SIZE = 20;

export type AdminProductSummary = {
  id: number;
  slug: string;
  name: string;
  /** Display units, for `formatPrice`; components never divide cents. */
  price: number;
  stockQuantity: number;
  category: string;
  department: string | null;
  thumbnail: { src: string; alt: string } | null;
};

export type AdminProduct = {
  id: number;
  slug: string;
  name: string;
  priceCents: number;
  categoryId: number;
  description: string;
  details: string[];
  sizes: string[] | null;
  tag: string | null;
  stockQuantity: number;
  /**
   * `updated_at` to the millisecond, sent back with an edit so the write can
   * refuse if someone else saved in between.
   */
  version: string;
  image: ProductImageInput | null;
};

/** A category products can be filed under: a child of a department. */
export type CategoryOption = { id: number; name: string; department: string };

const parents = alias(categories, "parents");

/** Products matching `q` (name or slug), newest first, one page at a time. */
export async function listAdminProducts({
  q = "",
  page = 1,
  pageSize = ADMIN_PRODUCTS_PAGE_SIZE,
}: {
  q?: string;
  page?: number;
  pageSize?: number;
}) {
  const pattern = q ? toContainsPattern(q) : null;
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      name: products.name,
      priceCents: products.priceCents,
      stockQuantity: products.stockQuantity,
      category: categories.name,
      department: parents.name,
      thumbnailSrc: productImages.src,
      thumbnailAlt: productImages.alt,
    })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(parents, eq(categories.parentId, parents.id))
    .leftJoin(
      productImages,
      and(
        eq(productImages.productId, products.id),
        eq(productImages.position, 0),
      ),
    )
    .where(
      pattern
        ? or(ilike(products.name, pattern), ilike(products.slug, pattern))
        : undefined,
    )
    .orderBy(desc(products.createdAt), desc(products.id))
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);

  const { items, hasMore } = takePage(rows, pageSize);
  return {
    products: items.map(
      ({
        thumbnailSrc,
        thumbnailAlt,
        priceCents,
        ...row
      }): AdminProductSummary => ({
        ...row,
        price: priceCents / 100,
        thumbnail: thumbnailSrc
          ? { src: thumbnailSrc, alt: thumbnailAlt ?? "" }
          : null,
      }),
    ),
    page,
    hasMore,
  };
}

export async function getAdminProduct(
  id: number,
): Promise<AdminProduct | null> {
  const row = await db.query.products.findFirst({
    where: eq(products.id, id),
    columns: {
      id: true,
      slug: true,
      name: true,
      priceCents: true,
      categoryId: true,
      description: true,
      details: true,
      sizes: true,
      tag: true,
      stockQuantity: true,
      updatedAt: true,
    },
    with: {
      images: {
        columns: { src: true, alt: true, width: true, height: true },
        where: eq(productImages.position, 0),
        limit: 1,
      },
    },
  });
  if (!row) return null;

  const { updatedAt, images, ...product } = row;
  return {
    ...product,
    version: updatedAt.toISOString(),
    image: images[0] ?? null,
  };
}

/** Every category a product can be filed under, grouped by department. */
export async function listCategoryOptions(): Promise<CategoryOption[]> {
  return db
    .select({
      id: categories.id,
      name: categories.name,
      department: parents.name,
    })
    .from(categories)
    .innerJoin(parents, eq(categories.parentId, parents.id))
    .orderBy(asc(parents.id), asc(categories.id));
}

export type WriteResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; reason: "slug-taken" | "category" | "not-found" | "stale" };

/** Whether `categoryId` is a leaf category (has a department above it). */
async function isLeafCategory(tx: Tx, categoryId: number): Promise<boolean> {
  const [row] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), isNotNull(categories.parentId)));
  return row !== undefined;
}

const productColumns = (input: ProductInput) => ({
  name: input.name,
  priceCents: input.priceCents,
  categoryId: input.categoryId,
  description: input.description,
  details: input.details,
  sizes: input.sizes,
  tag: input.tag,
});

/** The listing image (position 0), inserted or replaced. */
const saveImage = (tx: Tx, productId: number, image: ProductImageInput) =>
  tx
    .insert(productImages)
    .values({ productId, position: 0, ...image })
    .onConflictDoUpdate({
      target: [productImages.productId, productImages.position],
      set: image,
    });

/** Creates a product with no stock; stock is set separately. */
export async function createProduct(
  input: NewProductInput,
): Promise<WriteResult<{ id: number; slug: string }>> {
  try {
    return await withTransaction(async (tx) => {
      if (!(await isLeafCategory(tx, input.categoryId))) {
        return { ok: false, reason: "category" } as const;
      }
      const [created] = await tx
        .insert(products)
        .values({
          slug: input.slug,
          ...productColumns(input),
          stockQuantity: 0,
        })
        .returning({ id: products.id, slug: products.slug });
      await saveImage(tx, created.id, input.image);
      return { ok: true, ...created } as const;
    });
  } catch (error) {
    if (isUniqueViolation(error, "products_slug_unique")) {
      return { ok: false, reason: "slug-taken" };
    }
    throw error;
  }
}

/**
 * Saves an edit made against `version`. Refuses ("stale") if the product was
 * saved since, so two admins can't silently overwrite each other. Stock and
 * slug are never touched here.
 */
export async function updateProduct(
  id: number,
  version: string,
  input: ProductInput,
): Promise<WriteResult<{ slug: string; version: string }>> {
  return withTransaction(async (tx) => {
    if (!(await isLeafCategory(tx, input.categoryId))) {
      return { ok: false, reason: "category" } as const;
    }
    const [updated] = await tx
      .update(products)
      .set({ ...productColumns(input), updatedAt: sql`now()` })
      .where(
        and(
          eq(products.id, id),
          sql`date_trunc('milliseconds', ${products.updatedAt}) = ${version}::timestamptz`,
        ),
      )
      .returning({ slug: products.slug, updatedAt: products.updatedAt });
    if (!updated) {
      const [exists] = await tx
        .select({ id: products.id })
        .from(products)
        .where(eq(products.id, id));
      return { ok: false, reason: exists ? "stale" : "not-found" } as const;
    }
    await saveImage(tx, id, input.image);
    return {
      ok: true,
      slug: updated.slug,
      version: updated.updatedAt.toISOString(),
    } as const;
  });
}

// ---------------------------------------------------------------------------
// Stock
//
// `products.stock_quantity` is on-hand stock, already net of what open
// checkouts have reserved. Every change goes through a transaction that also
// appends a `stock_movements` row. Stock that existed before the log (seeded,
// or present when migration 0003 ran) has no opening row, so the log explains
// changes, not necessarily the full number.
// ---------------------------------------------------------------------------

export type StockResult =
  /** `changed` is false when the change left stock where it was. */
  | { ok: true; slug: string; quantity: number; changed: boolean }
  | { ok: false; reason: "stale"; current: number }
  | { ok: false; reason: "out-of-range"; current: number }
  | { ok: false; reason: "not-found" };

/** Who made an admin stock change and why, for the movement log. */
export type StockActor = { userId: string; note: string | null };

/**
 * Applies an admin stock change and logs it, atomically.
 *
 * - `set`: only if stock still equals `expected`, the number the admin was
 *   looking at. Checkout reserves stock concurrently, so a blind "set to 40"
 *   could undo a reservation; this refuses and reports the current number.
 * - `adjust`: adds or removes units relative to whatever stock is now ("+10
 *   delivered"), so it never conflicts with a checkout. It is refused below
 *   0, and above PRODUCT_LIMITS.stock only when adding: a release can leave
 *   stock over the cap, and removing units must still work then.
 *
 * The row is locked first, so the logged `quantity_after` is exact even with
 * checkouts running.
 */
export async function changeStock(
  id: number,
  change: StockChange,
  actor: StockActor,
): Promise<StockResult> {
  return withTransaction(async (tx) => {
    const [row] = await tx
      .select({ slug: products.slug, quantity: products.stockQuantity })
      .from(products)
      .where(eq(products.id, id))
      .for("update");
    if (!row) return { ok: false, reason: "not-found" } as const;

    let next: number;
    if (change.mode === "set") {
      // The parser bounds this too; checked again because this is exported.
      if (
        !Number.isInteger(change.quantity) ||
        change.quantity < 0 ||
        change.quantity > PRODUCT_LIMITS.stock
      ) {
        return {
          ok: false,
          reason: "out-of-range",
          current: row.quantity,
        } as const;
      }
      if (row.quantity !== change.expected) {
        return { ok: false, reason: "stale", current: row.quantity } as const;
      }
      next = change.quantity;
    } else {
      next = row.quantity + change.delta;
      if (next < 0 || (change.delta > 0 && next > PRODUCT_LIMITS.stock)) {
        return {
          ok: false,
          reason: "out-of-range",
          current: row.quantity,
        } as const;
      }
    }
    // Setting the number it already is changes nothing and logs nothing.
    if (next === row.quantity) {
      return {
        ok: true,
        slug: row.slug,
        quantity: next,
        changed: false,
      } as const;
    }

    await tx
      .update(products)
      .set({ stockQuantity: next })
      .where(eq(products.id, id));
    await tx.insert(stockMovements).values({
      productId: id,
      delta: next - row.quantity,
      quantityAfter: next,
      reason: change.mode === "set" ? "admin_set" : "admin_adjust",
      actorUserId: actor.userId,
      note: actor.note,
    });
    return { ok: true, slug: row.slug, quantity: next, changed: true } as const;
  });
}

export type StockRow = {
  id: number;
  slug: string;
  name: string;
  /** On hand: sellable now, already net of open reservations. */
  onHand: number;
  /**
   * Units held by orders whose stock hasn't been returned: open checkouts
   * (pending, processing) and orders flagged for review.
   */
  reserved: number;
  /**
   * Part of `reserved` held by unpaid (`pending`) checkouts already past their
   * expiry. `processing` orders are excluded: Stripe completed those sessions
   * and they wait on a payment, not an expiry.
   */
  reservedOverdue: number;
  /**
   * Part of `reserved` held by `needs_review` orders. No webhook will release
   * these: a person must decide whether to ship or refund.
   */
  reservedUnderReview: number;
};

export const STOCK_PAGE_SIZE = 25;

const stockFilters: Record<StockFilter, SQL | undefined> = {
  all: undefined,
  "sold-out": eq(products.stockQuantity, 0),
  low: and(
    gt(products.stockQuantity, 0),
    lte(products.stockQuantity, LOW_STOCK_AT),
  ),
  "in-stock": gt(products.stockQuantity, LOW_STOCK_AT),
};

/**
 * Products with their stock, lowest first so what needs attention is on top,
 * plus what open checkouts are holding. Never cached.
 */
export async function listStock({
  q = "",
  filter = "all",
  page = 1,
  pageSize = STOCK_PAGE_SIZE,
}: {
  q?: string;
  filter?: StockFilter;
  page?: number;
  pageSize?: number;
}) {
  const held = db
    .select({
      productId: orderItems.productId,
      reserved: sql<number>`sum(${orderItems.quantity})::int`.as("reserved"),
      overdue:
        sql<number>`coalesce(sum(${orderItems.quantity}) filter (where ${orders.status} = 'pending' and ${orders.expiresAt} < now()), 0)::int`.as(
          "overdue",
        ),
      underReview:
        sql<number>`coalesce(sum(${orderItems.quantity}) filter (where ${orders.status} = 'needs_review'), 0)::int`.as(
          "under_review",
        ),
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(
      and(
        sql`${orders.status} in ('pending', 'processing', 'needs_review')`,
        sql`${orders.stockReleasedAt} is null`,
        isNotNull(orderItems.productId),
      ),
    )
    .groupBy(orderItems.productId)
    .as("held");

  const pattern = q ? toContainsPattern(q) : null;
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      name: products.name,
      onHand: products.stockQuantity,
      reserved: sql<number>`coalesce(${held.reserved}, 0)`,
      reservedOverdue: sql<number>`coalesce(${held.overdue}, 0)`,
      reservedUnderReview: sql<number>`coalesce(${held.underReview}, 0)`,
    })
    .from(products)
    .leftJoin(held, eq(held.productId, products.id))
    .where(
      and(
        stockFilters[filter],
        pattern
          ? or(ilike(products.name, pattern), ilike(products.slug, pattern))
          : undefined,
      ),
    )
    .orderBy(asc(products.stockQuantity), asc(products.name), asc(products.id))
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);

  const { items, hasMore } = takePage(rows, pageSize);
  return { rows: items satisfies StockRow[], page, hasMore };
}

export type StockMovementRow = {
  id: number;
  createdAt: Date;
  delta: number;
  quantityAfter: number;
  reason: StockMovementReason;
  orderId: string | null;
  note: string | null;
  actorEmail: string | null;
};

/**
 * A product's most recent stock changes, newest first. Ordered by `id`, not
 * `created_at`: `now()` is the transaction's start time, so a transaction that
 * waited for the row lock can carry an earlier time than a change it
 * followed. Ids are assigned under the lock, so they give the true order.
 */
export async function listStockMovements(
  productId: number,
  limit = 15,
): Promise<StockMovementRow[]> {
  const rows = await db.query.stockMovements.findMany({
    where: eq(stockMovements.productId, productId),
    orderBy: [desc(stockMovements.id)],
    limit,
    columns: {
      id: true,
      createdAt: true,
      delta: true,
      quantityAfter: true,
      reason: true,
      orderId: true,
      note: true,
      actorUserId: true,
    },
  });
  const actorIds = [
    ...new Set(rows.map((row) => row.actorUserId).filter((id) => id !== null)),
  ];
  const actors = actorIds.length
    ? await db.query.user.findMany({
        where: (user, { inArray }) => inArray(user.id, actorIds),
        columns: { id: true, email: true },
      })
    : [];
  const emailById = new Map(actors.map((actor) => [actor.id, actor.email]));
  return rows.map(({ actorUserId, ...row }) => ({
    ...row,
    actorEmail: actorUserId ? (emailById.get(actorUserId) ?? null) : null,
  }));
}
