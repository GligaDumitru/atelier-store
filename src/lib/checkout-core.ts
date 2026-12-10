// Checkout rules, as pure functions: no Next.js, no database, no Stripe client.
//
// Prices and totals are computed here from product rows read inside the
// reserving transaction — never from the cart cookie or anything the browser
// sends. The same `reconcile` rules the cart page uses decide whether the bag
// can be bought as-is, so checkout never disagrees with what the shopper saw.

// Type-only, so this module stays free of the database at runtime.
import type { OrderStatus } from "@/db/schema";
import { reconcile, type Cart, type CartProduct } from "@/lib/cart-core";

export const CURRENCY = "usd";
/** Shipping is free in this release; kept explicit so totals stay honest. */
export const SHIPPING_CENTS = 0;
/**
 * How long a Checkout Session (and the stock it reserves) stays open. Stripe
 * requires at least 30 minutes; one extra minute absorbs clock skew.
 */
export const CHECKOUT_TTL_MS = 31 * 60 * 1000;
/**
 * Lifetime asked of Stripe, computed when the session is created. Two
 * minutes over Stripe's 30-minute minimum covers one SDK retry (20 s
 * timeout, see src/lib/stripe.ts) resending the same `expires_at`.
 */
export const SESSION_TTL_MS = 32 * 60 * 1000;
/** A paid order this recent whose items are all still in the bag triggers a warning. */
export const RECENT_PURCHASE_MS = 60 * 60 * 1000;
/**
 * The largest order total taken in one payment: Stripe's USD limit for a
 * Checkout Session ($999,999.99), which also keeps totals well inside the
 * `integer` order columns.
 */
export const MAX_ORDER_CENTS = 99_999_999;
/** Countries Stripe Checkout may collect a shipping address for. */
export const SHIPPING_COUNTRIES = ["US", "CA", "GB"] as const;
/** Tags this integration's sessions in the Stripe Dashboard. */
export const INTEGRATION_IDENTIFIER = "atelier-checkout-qmvhtrkz";

/** A product row locked for the reservation, plus its primary key. */
export type LockedProduct = CartProduct & { id: number };

export type OrderLineDraft = {
  productId: number;
  slug: string;
  name: string;
  size: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
};

export type OrderDraft = {
  lines: OrderLineDraft[];
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  /** Units to take from each product, keyed by product id. */
  reservations: Map<number, number>;
};

export type DraftResult =
  | { ok: true; draft: OrderDraft }
  /** `too-large`: every line can be bought, but not all in one payment. */
  | { ok: false; messages: string[]; reason: "bag" | "too-large" };

/**
 * The order to create for `cart`, priced from `products` (fresh, locked DB
 * rows). Refuses — rather than silently adjusting — when anything in the bag
 * can't be bought exactly as it stands: the shopper reviews the bag again.
 */
export function draftOrder(
  cart: Cart,
  products: ReadonlyMap<string, LockedProduct>,
): DraftResult {
  if (cart.lines.length === 0) {
    return { ok: false, messages: ["Your bag is empty."], reason: "bag" };
  }

  const view = reconcile(cart, products);
  if (view.notices.length > 0)
    return { ok: false, messages: view.notices, reason: "bag" };
  if (view.lines.length === 0) {
    return { ok: false, messages: ["Your bag is empty."], reason: "bag" };
  }

  const reservations = new Map<number, number>();
  const lines = view.lines.map((line): OrderLineDraft => {
    // reconcile only keeps lines whose product is in the map.
    const product = products.get(line.slug)!;
    reservations.set(
      product.id,
      (reservations.get(product.id) ?? 0) + line.quantity,
    );
    return {
      productId: product.id,
      slug: product.slug,
      name: product.name,
      size: line.size,
      unitPriceCents: product.priceCents,
      quantity: line.quantity,
      lineTotalCents: product.priceCents * line.quantity,
    };
  });

  const subtotalCents = lines.reduce(
    (sum, line) => sum + line.lineTotalCents,
    0,
  );
  if (subtotalCents + SHIPPING_CENTS > MAX_ORDER_CENTS) {
    return {
      ok: false,
      messages: [
        "This order is over $999,999.99, the most we can take in one payment. Remove some items and check out again.",
      ],
      reason: "too-large",
    };
  }
  return {
    ok: true,
    draft: {
      lines,
      subtotalCents,
      shippingCents: SHIPPING_CENTS,
      totalCents: subtotalCents + SHIPPING_CENTS,
      reservations,
    },
  };
}

type StoredLine = Pick<
  OrderLineDraft,
  "name" | "size" | "unitPriceCents" | "quantity"
>;

/**
 * Stripe line items from the order's stored lines. Amounts come from our
 * order rows; Stripe holds no catalogue of ours.
 */
export const toStripeLineItems = (lines: StoredLine[], currency = CURRENCY) =>
  lines.map((line) => ({
    quantity: line.quantity,
    price_data: {
      currency,
      unit_amount: line.unitPriceCents,
      product_data: {
        name: line.size ? `${line.name} — Size ${line.size}` : line.name,
      },
    },
  }));

/** What Stripe reported about a Checkout Session, reduced to what we check. */
export type SessionFacts = {
  clientReferenceId: string | null;
  amountTotal: number | null;
  currency: string | null;
};

/**
 * Whether a Stripe session really belongs to this order and charges what we
 * priced. A mismatch means something is wrong and needs a human.
 */
export const sessionMatchesOrder = (
  session: SessionFacts,
  order: { id: string; totalCents: number; currency: string },
): boolean =>
  session.clientReferenceId === order.id &&
  session.amountTotal === order.totalCents &&
  session.currency === order.currency;

/**
 * Whether a failed session create may still have made the session on
 * Stripe's side: the request timed out or the connection dropped (stripe-node
 * throws `StripeConnectionError` for both), or Stripe answered with a server
 * error. Any other refusal means no session exists.
 */
export const mayHaveCreatedSession = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const { type, statusCode } = error as {
    type?: unknown;
    statusCode?: unknown;
  };
  return (
    type === "StripeConnectionError" ||
    (type === "StripeAPIError" &&
      typeof statusCode === "number" &&
      statusCode >= 500)
  );
};

/** Stripe session ids look like `cs_test_…` / `cs_live_…`. */
export const isCheckoutSessionId = (value: string | null): value is string =>
  typeof value === "string" && /^cs_[A-Za-z0-9_]{1,250}$/.test(value);

/** Our order ids are UUIDs. */
export const isOrderId = (value: string | null): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

// ---------------------------------------------------------------------------
// Webhook transitions
// ---------------------------------------------------------------------------

/** The Checkout Session events the current flow acts on. Others are ignored. */
const HANDLED_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
] as const;
export type HandledEvent = (typeof HANDLED_EVENTS)[number];

export const isHandledEvent = (type: string): type is HandledEvent =>
  (HANDLED_EVENTS as readonly string[]).includes(type);

/** What a webhook event should do to an order. */
export type Transition =
  | { kind: "none" }
  | { kind: "processing" }
  | { kind: "paid" }
  | { kind: "release"; to: "failed" | "expired" }
  | { kind: "review"; reason: string };

const OPEN: OrderStatus[] = ["pending", "processing"];
/** Stock already handed back: a payment now must not silently become "paid". */
const RELEASED: OrderStatus[] = ["failed", "expired", "cancelled"];

/**
 * The order change for a verified Stripe event. Pure, so every pair of
 * (event, current status) — including duplicates and out-of-order delivery —
 * is unit-tested. Terminal states never regress: a `paid` order ignores
 * everything, and a payment for an order whose stock was already returned
 * goes to `needs_review` rather than `paid`.
 */
export function planTransition(
  event: HandledEvent,
  status: OrderStatus,
  session: SessionFacts & {
    paymentStatus: string;
    paymentIntentId: string | null;
  },
  order: { id: string; totalCents: number; currency: string },
): Transition {
  const settled =
    session.paymentStatus === "paid" ||
    session.paymentStatus === "no_payment_required";

  switch (event) {
    case "checkout.session.expired":
      return status === "pending"
        ? { kind: "release", to: "expired" }
        : { kind: "none" };

    case "checkout.session.async_payment_failed":
      return OPEN.includes(status)
        ? { kind: "release", to: "failed" }
        : { kind: "none" };

    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      if (status === "paid" || status === "needs_review")
        return { kind: "none" };

      const payingNow =
        event === "checkout.session.async_payment_succeeded" || settled;
      if (!sessionMatchesOrder(session, order)) {
        return { kind: "review", reason: "session does not match order" };
      }
      if (RELEASED.includes(status)) {
        return payingNow
          ? { kind: "review", reason: `payment received for ${status} order` }
          : { kind: "none" };
      }
      if (!payingNow) {
        // Completed with a delayed method: wait for async_payment_*.
        return status === "pending" ? { kind: "processing" } : { kind: "none" };
      }
      if (!session.paymentIntentId) {
        return { kind: "review", reason: "paid session has no PaymentIntent" };
      }
      return { kind: "paid" };
    }
  }
}
