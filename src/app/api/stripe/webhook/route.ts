// Stripe webhook endpoint. The only source of payment confirmation.
//
// 1. The raw body is verified against the `Stripe-Signature` header with
//    STRIPE_WEBHOOK_SECRET before anything is parsed or trusted. A missing or
//    bad signature is a 400 and touches nothing.
// 2. Only the Checkout Session events the current flow needs are handled;
//    anything else is acknowledged (200) and ignored.
// 3. Handled events are applied idempotently (see checkout-webhook.ts).
//    A failure returns 500 so Stripe retries the event.
// 4. Every 500 reports `stripe_webhook.failed` and every 400
//    `stripe_webhook.bad_signature`; an order flagged for review reports
//    `order.needs_review`, and an event the transaction returned a warning for
//    (`no_order_id`, `order_not_found`, `missing_shipping`) reports it, both
//    once the transaction has committed. Each of these waits for the report
//    to send before returning (spec 0003, AC-7, AC-8).

import { revalidateTag } from "next/cache";
import Stripe from "stripe";
import {
  isHandledEvent,
  isOrderId,
  type HandledEvent,
} from "@/lib/checkout-core";
import { applyCheckoutEvent } from "@/lib/checkout-webhook";
import { log } from "@/lib/log";
import { getStripe } from "@/lib/stripe";

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status });

const FLUSH_MS = 2000;

/** Waits for queued reports, so Vercel doesn't freeze the function first. */
const reply = async (status: number, body: Record<string, unknown>) => {
  await log.flush(FLUSH_MS);
  return json(status, body);
};

/** The order a verified event names, if it carries a valid one. */
const orderIdOf = (event: Stripe.Event): string | undefined => {
  const metadata = (event.data.object as { metadata?: unknown }).metadata;
  const id =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).order_id
      : undefined;
  return typeof id === "string" && isOrderId(id) ? id : undefined;
};

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    log.error(
      "stripe_webhook.failed",
      { reason: "secret_missing" },
      undefined,
      { fingerprint: ["unverified"] },
    );
    return reply(500, { error: "not configured" });
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    log.warn("stripe_webhook.bad_signature", { reason: "missing" });
    return reply(400, { error: "missing signature" });
  }

  let stripe: Stripe;
  try {
    stripe = getStripe();
  } catch (error) {
    log.error(
      "stripe_webhook.failed",
      { reason: "client_unavailable" },
      error,
      { fingerprint: ["unverified"] },
    );
    return reply(500, { error: "not configured" });
  }

  // Verify the exact bytes Stripe signed: never re-serialised JSON.
  const payload = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(payload, signature, secret);
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
      log.warn("stripe_webhook.bad_signature", { reason: "invalid" });
      return reply(400, { error: "invalid signature" });
    }
    log.error("stripe_webhook.failed", { reason: "verify_failed" }, error, {
      fingerprint: ["unverified"],
    });
    return reply(500, { error: "verification failed" });
  }

  if (!isHandledEvent(event.type))
    return json(200, { received: true, ignored: true });

  try {
    const result = await applyCheckoutEvent(
      event as Stripe.Event & { type: HandledEvent },
    );
    for (const slug of result.slugs)
      revalidateTag(`product:${slug}`, { expire: 0 });
    if (result.slugs.length > 0) revalidateTag("products", { expire: 0 });

    const body = { received: true, outcome: result.outcome };
    if (result.warning) {
      const { event: name, ...fields } = result.warning;
      log.warn(name, { eventId: event.id, eventType: event.type, ...fields });
    }
    if (result.review && result.orderId) {
      log.error(
        "order.needs_review",
        {
          orderId: result.orderId,
          reason: result.review.reason,
          userId: result.review.userId,
          eventId: event.id,
          sessionId: result.review.sessionId,
          path: "webhook",
        },
        undefined,
        { fingerprint: [result.orderId] },
      );
      return reply(200, body);
    }
    return result.warning ? reply(200, body) : json(200, body);
  } catch (error) {
    log.error(
      "stripe_webhook.failed",
      {
        reason: "apply_failed",
        eventId: event.id,
        eventType: event.type,
        orderId: orderIdOf(event),
      },
      error,
      { fingerprint: [event.type] },
    );
    return reply(500, { error: "processing failed" });
  }
}
