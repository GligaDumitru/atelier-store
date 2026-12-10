// Applies verified Stripe Checkout Session events to orders. The only code
// that sets an order `paid`.
//
// Each event is handled in one transaction that first records the event id
// in `stripe_events`. A redelivered event finds its id already there and
// changes nothing; a failed attempt rolls the id back too, so Stripe's retry
// is processed from scratch. Status writes are additionally guarded by the
// order's current status, so different events with the same effect (or out
// of order) can't double-apply or regress an order.

import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type Stripe from "stripe";
import { orders, stripeEvents, type OrderShipping } from "@/db/schema";
import { withTransaction } from "@/db/tx";
import {
  knownPaymentStatus,
  paymentIntentId,
  releaseInTx,
} from "@/lib/checkout";
import {
  isOrderId,
  planTransition,
  type HandledEvent,
  type Transition,
} from "@/lib/checkout-core";
import { log } from "@/lib/log";

export type EventResult = {
  outcome: "duplicate" | "unknown-order" | Transition["kind"];
  orderId?: string;
  /** Products restocked, for cache invalidation. */
  slugs: string[];
  /**
   * Set when this event moved the order to `needs_review`. The caller reports
   * it after the transaction has committed, so an alert always matches a
   * stored status (spec 0003, AC-8).
   */
  review?: { reason: string; userId: string; sessionId: string };
};

type ShippingDetails = NonNullable<
  NonNullable<
    Stripe.Checkout.Session["collected_information"]
  >["shipping_details"]
>;

/**
 * The shipping address on a session. Event payloads follow the webhook
 * endpoint's API version, not the client's pinned one: current versions put
 * the address under `collected_information`, older ones under a top-level
 * `shipping_details`, so both are read.
 */
const shippingOf = (session: Stripe.Checkout.Session): OrderShipping | null => {
  const legacy = (session as { shipping_details?: ShippingDetails | null })
    .shipping_details;
  const details = session.collected_information?.shipping_details ?? legacy;
  if (!details?.address) return null;
  const a = details.address;
  return {
    name: details.name,
    address: {
      line1: a.line1 ?? null,
      line2: a.line2 ?? null,
      city: a.city ?? null,
      state: a.state ?? null,
      postalCode: a.postal_code ?? null,
      country: a.country ?? null,
    },
  };
};

/**
 * `event` must already be signature-verified and of a handled type; its
 * `data.object` is the Checkout Session as Stripe sent it.
 */
export async function applyCheckoutEvent(
  event: Stripe.Event & { type: HandledEvent },
): Promise<EventResult> {
  const session = event.data.object as Stripe.Checkout.Session;
  const orderId = session.metadata?.order_id ?? session.client_reference_id;

  return withTransaction(async (tx): Promise<EventResult> => {
    const fresh = await tx
      .insert(stripeEvents)
      .values({ id: event.id, type: event.type })
      .onConflictDoNothing()
      .returning({ id: stripeEvents.id });
    if (fresh.length === 0) return { outcome: "duplicate", slugs: [] };

    if (!isOrderId(orderId)) {
      log.warn("stripe_webhook.no_order_id", {
        eventId: event.id,
        eventType: event.type,
      });
      return { outcome: "unknown-order", slugs: [] };
    }

    const [order] = await tx
      .select({
        id: orders.id,
        userId: orders.userId,
        status: orders.status,
        totalCents: orders.totalCents,
        currency: orders.currency,
        stripeCheckoutSessionId: orders.stripeCheckoutSessionId,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update");
    if (!order) {
      log.warn("stripe_webhook.order_not_found", {
        eventId: event.id,
        orderId,
      });
      return { outcome: "unknown-order", orderId, slugs: [] };
    }

    const facts = {
      clientReferenceId: session.client_reference_id,
      amountTotal: session.amount_total,
      currency: session.currency,
      paymentStatus: session.payment_status,
      paymentIntentId: paymentIntentId(session),
    };
    let transition = planTransition(event.type, order.status, facts, order);

    // A session other than the one recorded on the order (e.g. one replaced
    // by a newer checkout) may only end quietly; money arriving on it is
    // flagged, never counted as this order's payment.
    if (
      order.stripeCheckoutSessionId &&
      order.stripeCheckoutSessionId !== session.id &&
      transition.kind !== "none" &&
      transition.kind !== "review"
    ) {
      transition =
        transition.kind === "paid" || transition.kind === "processing"
          ? { kind: "review", reason: "payment on a superseded session" }
          : { kind: "none" };
    }

    const now = new Date();
    const shipping = shippingOf(session);
    if (
      !shipping &&
      (transition.kind === "paid" || transition.kind === "processing")
    ) {
      // Checkout always collects an address; none usually means the webhook
      // endpoint runs an API version this code doesn't read.
      log.warn("stripe_webhook.missing_shipping", {
        eventId: event.id,
        orderId,
      });
    }
    const stripeFields = {
      stripePaymentStatus: knownPaymentStatus(session.payment_status),
      // A later event without these (e.g. async_payment_succeeded from an
      // endpoint version without the address) never erases recorded values.
      stripePaymentIntentId: facts.paymentIntentId ?? undefined,
      shipping: shipping ?? undefined,
      updatedAt: now,
    };
    /** The order's own session, as opposed to an earlier, replaced one. */
    const ownSession =
      !order.stripeCheckoutSessionId ||
      order.stripeCheckoutSessionId === session.id;

    switch (transition.kind) {
      case "none":
        return { outcome: "none", orderId, slugs: [] };

      case "processing":
        await tx
          .update(orders)
          .set({ status: "processing", ...stripeFields })
          .where(and(eq(orders.id, orderId), eq(orders.status, "pending")));
        return { outcome: "processing", orderId, slugs: [] };

      case "paid":
        await tx
          .update(orders)
          .set({ status: "paid", paidAt: now, ...stripeFields })
          .where(
            and(
              eq(orders.id, orderId),
              inArray(orders.status, ["pending", "processing"]),
            ),
          );
        return { outcome: "paid", orderId, slugs: [] };

      case "review":
        // Its stock stays held: money may have been taken, so only a person
        // can decide whether to ship or refund. /admin/stock shows it.
        await tx
          .update(orders)
          .set(
            ownSession
              ? { status: "needs_review", ...stripeFields }
              : // A replaced session's payment, address and status are not
                // this order's: flag it and leave the order's record alone.
                { status: "needs_review", updatedAt: now },
          )
          .where(eq(orders.id, orderId));
        return {
          outcome: "review",
          orderId,
          slugs: [],
          review: {
            reason: transition.reason,
            userId: order.userId,
            sessionId: session.id,
          },
        };

      case "release":
        return {
          outcome: "release",
          orderId,
          slugs: await releaseInTx(tx, orderId, transition.to, [
            "pending",
            "processing",
          ]),
        };
    }
  });
}
