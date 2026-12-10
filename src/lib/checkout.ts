// Server side of checkout: reserve stock and create the order in one
// transaction, open a Stripe Checkout Session for it, and hand stock back
// when a checkout ends without payment.
//
// Payment is never confirmed here. The furthest this module moves an order is
// `processing` — "Stripe says the session is complete" — and only from data
// fetched from Stripe's API server-to-server. `paid` is set by the webhook.

import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { db } from "@/db";
import { isUniqueViolation } from "@/db/errors";
import {
  orderItems,
  orders,
  products,
  stockMovements,
  stripePaymentStatuses,
  type OrderStatus,
  type StripePaymentStatus,
} from "@/db/schema";
import { withTransaction, type Tx } from "@/db/tx";
import { cartContains, type Cart, type CartLine } from "@/lib/cart-core";
import {
  CHECKOUT_TTL_MS,
  CURRENCY,
  draftOrder,
  INTEGRATION_IDENTIFIER,
  mayHaveCreatedSession,
  RECENT_PURCHASE_MS,
  SESSION_TTL_MS,
  sessionMatchesOrder,
  SHIPPING_COUNTRIES,
  toStripeLineItems,
  type LockedProduct,
  type SessionFacts,
} from "@/lib/checkout-core";
import { log } from "@/lib/log";
import type { SessionUser } from "@/lib/session";
import { appOrigin, getStripe } from "@/lib/stripe";

/** A reason checkout can't go ahead that the shopper should read. */
export class CheckoutRefusal extends Error {
  constructor(
    readonly messages: string[],
    /**
     * `bag`: the bag can't be bought as it stands (stock, sizes), so it is
     * updated for review. A price change alone is not a refusal: the order
     * takes the current price, which Stripe's page shows before payment.
     */
    readonly reason: "bag" | "other" = "other",
  ) {
    super(messages.join(" "));
    this.name = "CheckoutRefusal";
  }
}

export type ReservedOrder = {
  id: string;
  email: string;
  currency: string;
  totalCents: number;
  expiresAt: Date;
  lines: {
    name: string;
    size: string | null;
    unitPriceCents: number;
    quantity: number;
  }[];
  /** Slugs whose stock changed, for cache invalidation. */
  slugs: string[];
};

/**
 * Locks the bag's products, re-checks stock, sizes and prices against them,
 * takes the stock, and writes the order and its line snapshots — all or
 * nothing. The cart is the untrusted cookie; only slugs, sizes and quantities
 * are read from it.
 */
export async function reserveOrder(
  user: SessionUser,
  cart: Cart,
): Promise<ReservedOrder> {
  const slugs = [...new Set(cart.lines.map((line) => line.slug))];
  if (slugs.length === 0) throw new CheckoutRefusal(["Your bag is empty."]);

  try {
    return await withTransaction(async (tx) => {
      // Lock in id order so concurrent checkouts can't deadlock each other.
      const rows = await tx
        .select({
          id: products.id,
          slug: products.slug,
          name: products.name,
          priceCents: products.priceCents,
          stockQuantity: products.stockQuantity,
          sizes: products.sizes,
        })
        .from(products)
        .where(inArray(products.slug, slugs))
        .orderBy(products.id)
        .for("update");

      const locked = new Map<string, LockedProduct>(
        rows.map((row) => [
          row.slug,
          { ...row, sizes: row.sizes?.length ? row.sizes : null },
        ]),
      );

      const result = draftOrder(cart, locked);
      if (!result.ok) {
        throw new CheckoutRefusal(
          result.messages,
          result.reason === "bag" ? "bag" : "other",
        );
      }
      const { draft } = result;

      // `updated_at` is left alone: it versions admin edits to the product's
      // details, and a checkout must not make an open edit look stale.
      const taken: {
        productId: number;
        quantity: number;
        quantityAfter: number;
      }[] = [];
      for (const [productId, quantity] of draft.reservations) {
        const [row] = await tx
          .update(products)
          .set({ stockQuantity: sql`${products.stockQuantity} - ${quantity}` })
          .where(
            and(
              eq(products.id, productId),
              gte(products.stockQuantity, quantity),
            ),
          )
          .returning({ quantityAfter: products.stockQuantity });
        // Unreachable while the rows are locked; kept as a hard stop.
        if (!row) {
          throw new CheckoutRefusal(
            ["An item in your bag just sold out."],
            "bag",
          );
        }
        taken.push({ productId, quantity, ...row });
      }

      const id = randomUUID();
      const expiresAt = new Date(Date.now() + CHECKOUT_TTL_MS);
      await tx.insert(orders).values({
        id,
        userId: user.id,
        status: "pending",
        currency: CURRENCY,
        subtotalCents: draft.subtotalCents,
        shippingCents: draft.shippingCents,
        totalCents: draft.totalCents,
        email: user.email,
        expiresAt,
      });
      await tx
        .insert(orderItems)
        .values(draft.lines.map((line) => ({ orderId: id, ...line })));
      await tx.insert(stockMovements).values(
        taken.map(({ productId, quantity, quantityAfter }) => ({
          productId,
          delta: -quantity,
          quantityAfter,
          reason: "reserve" as const,
          orderId: id,
        })),
      );

      return {
        id,
        email: user.email,
        currency: CURRENCY,
        totalCents: draft.totalCents,
        expiresAt,
        lines: draft.lines,
        slugs: draft.lines.map((line) => line.slug),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error, "orders_one_pending_per_user")) {
      throw new CheckoutRefusal([
        "You already have a checkout in progress. Try again in a moment.",
      ]);
    }
    throw error;
  }
}

/**
 * Ends an open order without payment and returns its stock — at most once,
 * whoever calls first. Returns the slugs restocked (empty if nothing changed).
 */
export async function releaseOrder(
  orderId: string,
  to: Extract<OrderStatus, "cancelled" | "expired" | "failed">,
  from: OrderStatus[] = ["pending"],
  options: { onlyWithoutSession?: boolean } = {},
): Promise<string[]> {
  return withTransaction((tx) => releaseInTx(tx, orderId, to, from, options));
}

export async function releaseInTx(
  tx: Tx,
  orderId: string,
  to: OrderStatus,
  from: OrderStatus[],
  { onlyWithoutSession = false }: { onlyWithoutSession?: boolean } = {},
): Promise<string[]> {
  const ended = await tx
    .update(orders)
    .set({ status: to, stockReleasedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(orders.id, orderId),
        inArray(orders.status, from),
        isNull(orders.stockReleasedAt),
        // A session saved since the caller looked means it's live: leave it.
        onlyWithoutSession ? isNull(orders.stripeCheckoutSessionId) : undefined,
      ),
    )
    .returning({ id: orders.id });
  if (ended.length === 0) return [];

  const items = await tx
    .select({
      productId: orderItems.productId,
      slug: orderItems.slug,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  const byProduct = new Map<number, number>();
  for (const item of items) {
    if (item.productId === null) continue; // product deleted since
    byProduct.set(
      item.productId,
      (byProduct.get(item.productId) ?? 0) + item.quantity,
    );
  }
  for (const [productId, quantity] of [...byProduct].sort(
    ([a], [b]) => a - b,
  )) {
    const [row] = await tx
      .update(products)
      .set({ stockQuantity: sql`${products.stockQuantity} + ${quantity}` })
      .where(eq(products.id, productId))
      .returning({ quantityAfter: products.stockQuantity });
    if (row) {
      await tx.insert(stockMovements).values({
        productId,
        delta: quantity,
        quantityAfter: row.quantityAfter,
        reason: "release",
        orderId,
      });
    }
  }
  return [...new Set(items.map((item) => item.slug))];
}

/**
 * The Checkout Session request for a reserved order. Built once per attempt:
 * replaying it under the same idempotency key needs the identical body, and
 * `expires_at` would differ if it were rebuilt.
 */
const sessionParams = (
  order: ReservedOrder,
  origin: string,
): Stripe.Checkout.SessionCreateParams => ({
  mode: "payment",
  line_items: toStripeLineItems(order.lines, order.currency),
  client_reference_id: order.id,
  metadata: { order_id: order.id },
  payment_intent_data: { metadata: { order_id: order.id } },
  customer_email: order.email,
  shipping_address_collection: {
    allowed_countries: [...SHIPPING_COUNTRIES],
  },
  shipping_options: [
    {
      shipping_rate_data: {
        type: "fixed_amount",
        display_name: "Free shipping",
        fixed_amount: { amount: 0, currency: order.currency },
      },
    },
  ],
  // From now, not from the reservation, so the minimum always holds.
  expires_at: Math.floor((Date.now() + SESSION_TTL_MS) / 1000),
  success_url: `${origin}/checkout/complete?session_id={CHECKOUT_SESSION_ID}`,
  cancel_url: `${origin}/checkout/cancel?order=${order.id}`,
  integration_identifier: INTEGRATION_IDENTIFIER,
});

/** How long the clean up replay may take; the shopper is still waiting. */
const ORPHAN_REPLAY_TIMEOUT_MS = 10_000;

/**
 * A create that timed out may still have made the session. Replaying the
 * identical request under the same idempotency key returns that session
 * (Stripe keeps a key's result for 24 hours) rather than a second one, so it
 * can be expired: its order is already cancelled and its stock back on sale.
 * Best effort. If the replay fails too, the session lapses at `expires_at`,
 * and a payment on it reaches the webhook as an order whose stock was
 * released, which is flagged for review.
 */
async function expireOrphanedSession(
  stripe: Stripe,
  params: Stripe.Checkout.SessionCreateParams,
  idempotencyKey: string,
): Promise<void> {
  try {
    const session = await stripe.checkout.sessions.create(params, {
      idempotencyKey,
      timeout: ORPHAN_REPLAY_TIMEOUT_MS,
      maxNetworkRetries: 0,
    });
    if (session.status === "open")
      await stripe.checkout.sessions.expire(session.id);
  } catch {
    // Nothing more to do: the caller logs the original failure.
  }
}

/**
 * Opens the Stripe Checkout Session for a reserved order and records its id.
 * If Stripe can't open it, the reservation is undone before rethrowing, and a
 * session Stripe may have made anyway is expired.
 */
export async function openCheckoutSession(
  order: ReservedOrder,
): Promise<string> {
  // A retried request for the same order returns the same session.
  const idempotencyKey = `checkout-session-${order.id}`;
  let stripe: Stripe | undefined;
  let params: Stripe.Checkout.SessionCreateParams | undefined;
  let session: Stripe.Checkout.Session;
  try {
    // Inside the try: missing config must hand the reserved stock back too.
    stripe = getStripe();
    params = sessionParams(order, appOrigin());
    session = await stripe.checkout.sessions.create(params, {
      idempotencyKey,
    });
  } catch (error) {
    try {
      await releaseOrder(order.id, "cancelled");
    } finally {
      if (stripe && params && mayHaveCreatedSession(error))
        await expireOrphanedSession(stripe, params, idempotencyKey);
    }
    throw error;
  }

  if (!session.url || !sessionMatchesOrder(sessionFacts(session), order)) {
    // Thrown, not logged: the caller logs it once as checkout.start_failed.
    await stripe.checkout.sessions.expire(session.id).catch(() => {});
    await releaseOrder(order.id, "cancelled");
    throw new Error(`Checkout Session did not match order ${order.id}`);
  }

  let saved: { id: string }[];
  try {
    saved = await db
      .update(orders)
      .set({
        stripeCheckoutSessionId: session.id,
        expiresAt: new Date(session.expires_at * 1000),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orders.id, order.id),
          eq(orders.status, "pending"),
          isNull(orders.stripeCheckoutSessionId),
        ),
      )
      .returning({ id: orders.id });
  } catch (error) {
    // An order without its session id can't be closed through Stripe later,
    // so never hand the shopper a payable session for it.
    await stripe.checkout.sessions.expire(session.id).catch(() => {});
    await releaseOrder(order.id, "cancelled").catch(() => {});
    throw error;
  }
  if (saved.length === 0) {
    // Closed meanwhile (a checkout started in another tab): its stock is
    // already back on sale, so this session must never be paid.
    await stripe.checkout.sessions.expire(session.id).catch(() => {});
    throw new CheckoutRefusal([
      "Checkout was restarted in another tab. Try again from your bag.",
    ]);
  }

  return session.url;
}

type OpenOrder = {
  id: string;
  userId: string;
  totalCents: number;
  currency: string;
  stripeCheckoutSessionId: string | null;
  createdAt: Date;
};

/**
 * An order without a session id this old was abandoned mid-creation (crash,
 * failed save). Younger ones may still be waiting on Stripe — the SDK can
 * take minutes with retries — so they are left alone.
 */
const SESSIONLESS_ABANDONED_MS = 5 * 60 * 1000;

/** Stripe's `payment_status`, or null for a value this code doesn't know. */
export const knownPaymentStatus = (
  value: string,
): StripePaymentStatus | null =>
  (stripePaymentStatuses as readonly string[]).includes(value)
    ? (value as StripePaymentStatus)
    : null;

/** What `sessionMatchesOrder` checks, read from a Stripe session. */
export const sessionFacts = (
  session: Stripe.Checkout.Session,
): SessionFacts => ({
  clientReferenceId: session.client_reference_id,
  amountTotal: session.amount_total,
  currency: session.currency,
});

export const paymentIntentId = (
  session: Stripe.Checkout.Session,
): string | null =>
  typeof session.payment_intent === "string"
    ? session.payment_intent
    : (session.payment_intent?.id ?? null);

/** Which shopper facing route found a completed session (spec 0003, AC-8). */
export type CompletionPath = "checkout_complete" | "checkout_cancel";

/**
 * Records that Stripe reports the session complete. Moves `pending` to
 * `processing` only — the webhook decides `paid`. A session that doesn't
 * match the order (reference, amount, currency) goes to `needs_review`, and
 * `flagged` is true only when this call stored that change (a webhook that
 * got there first means no second alert).
 */
export async function recordCompletedSession(
  order: OpenOrder,
  session: Stripe.Checkout.Session,
  path: CompletionPath,
): Promise<{ flagged: boolean }> {
  if (session.status !== "complete") return { flagged: false };

  const matches = sessionMatchesOrder(sessionFacts(session), order);
  const updated = await db
    .update(orders)
    .set({
      status: matches ? "processing" : "needs_review",
      stripePaymentStatus: knownPaymentStatus(session.payment_status),
      stripePaymentIntentId: paymentIntentId(session),
      updatedAt: new Date(),
    })
    .where(and(eq(orders.id, order.id), eq(orders.status, "pending")))
    .returning({ id: orders.id });

  const flagged = !matches && updated.length > 0;
  if (flagged) {
    // Same event as the webhook's, so one search finds every order flagged
    // for review (see /admin/stock).
    log.error(
      "order.needs_review",
      {
        orderId: order.id,
        reason: "completed session does not match order",
        userId: order.userId,
        sessionId: session.id,
        path,
      },
      undefined,
      { fingerprint: [order.id] },
    );
    // Vercel may freeze the function once the response is sent.
    await log.flush(2000);
  }
  return { flagged };
}

/**
 * Closes an open checkout the shopper walked away from: expires the Stripe
 * session, then returns the stock. If Stripe says the session already
 * completed (paid in another tab), the order is recorded as such instead.
 */
export async function closeCheckout(
  order: OpenOrder,
): Promise<{ outcome: "released" | "completed" | "open"; slugs: string[] }> {
  if (!order.stripeCheckoutSessionId) {
    if (Date.now() - order.createdAt.getTime() < SESSIONLESS_ABANDONED_MS) {
      // Another request is probably still creating its session.
      return { outcome: "open", slugs: [] };
    }
    // Creation failed or crashed mid-way; only release if still sessionless.
    const slugs = await releaseOrder(order.id, "cancelled", ["pending"], {
      onlyWithoutSession: true,
    });
    return { outcome: slugs.length > 0 ? "released" : "open", slugs };
  }

  const stripe = getStripe();
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.expire(
      order.stripeCheckoutSessionId,
    );
  } catch {
    // Already expired or completed: ask Stripe which.
    session = await stripe.checkout.sessions.retrieve(
      order.stripeCheckoutSessionId,
    );
  }

  if (session.status === "expired") {
    return {
      outcome: "released",
      slugs: await releaseOrder(order.id, "cancelled"),
    };
  }
  if (session.status === "complete") {
    await recordCompletedSession(order, session, "checkout_cancel");
    return { outcome: "completed", slugs: [] };
  }
  return { outcome: "open", slugs: [] };
}

const openOrderColumns = {
  id: true,
  userId: true,
  totalCents: true,
  currency: true,
  stripeCheckoutSessionId: true,
  createdAt: true,
} as const;

/**
 * Closes every `pending` order of this user so a new checkout can start.
 * Restocked slugs are pushed into `released` as each order closes, so the
 * caller can invalidate them even if a later one throws. Returns the id of
 * an order Stripe says was already paid for (e.g. in another tab).
 */
export async function closePendingCheckouts(
  userId: string,
  released: string[],
): Promise<{ completedOrderId: string | null }> {
  const pending = await db.query.orders.findMany({
    columns: openOrderColumns,
    where: and(eq(orders.userId, userId), eq(orders.status, "pending")),
  });

  let completedOrderId: string | null = null;
  for (const order of pending) {
    const closed = await closeCheckout(order);
    released.push(...closed.slugs);
    if (closed.outcome === "completed") completedOrderId = order.id;
  }
  return { completedOrderId };
}

/** The items of an order, as cart lines. */
export async function orderLines(orderId: string): Promise<CartLine[]> {
  return db
    .select({
      slug: orderItems.slug,
      size: orderItems.size,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));
}

/**
 * A recent `processing` / `paid` order of this user whose items are all
 * still in `cart` — most likely paid in a tab that never reached the success
 * page, so the bag was never emptied. Null when there is none. `except` is
 * an order the shopper already confirmed buying again after.
 */
export async function findRecentPurchaseInCart(
  userId: string,
  cart: Cart,
  except: string | null = null,
): Promise<string | null> {
  const recent = await db.query.orders.findMany({
    columns: { id: true },
    with: { items: { columns: { slug: true, size: true, quantity: true } } },
    where: and(
      eq(orders.userId, userId),
      inArray(orders.status, ["processing", "paid"]),
      gte(orders.createdAt, new Date(Date.now() - RECENT_PURCHASE_MS)),
    ),
    orderBy: desc(orders.createdAt),
    limit: 5,
  });
  return (
    recent.find(
      (order) => order.id !== except && cartContains(cart, order.items),
    )?.id ?? null
  );
}

/** This user's order behind a Stripe session id, or undefined. */
export const findOrderBySession = (userId: string, sessionId: string) =>
  db.query.orders.findFirst({
    columns: { ...openOrderColumns, status: true },
    where: and(
      eq(orders.userId, userId),
      eq(orders.stripeCheckoutSessionId, sessionId),
    ),
  });

/** This user's order by id, or undefined. */
export const findOrderForUser = (userId: string, orderId: string) =>
  db.query.orders.findFirst({
    columns: { ...openOrderColumns, status: true },
    where: and(eq(orders.userId, userId), eq(orders.id, orderId)),
  });
