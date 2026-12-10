// Stripe webhook endpoint. The only source of payment confirmation.
//
// 1. The raw body is verified against the `Stripe-Signature` header with
//    STRIPE_WEBHOOK_SECRET before anything is parsed or trusted. A missing or
//    bad signature is a 400 and touches nothing.
// 2. Only the Checkout Session events the current flow needs are handled;
//    anything else is acknowledged (200) and ignored.
// 3. Handled events are applied idempotently (see checkout-webhook.ts).
//    A failure returns 500 so Stripe retries the event.

import { revalidateTag } from "next/cache";
import Stripe from "stripe";
import { isHandledEvent, type HandledEvent } from "@/lib/checkout-core";
import { applyCheckoutEvent } from "@/lib/checkout-webhook";
import { log } from "@/lib/log";
import { getStripe } from "@/lib/stripe";

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status });

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    log.error(
      "stripe_webhook.failed",
      { reason: "secret_missing" },
      undefined,
      { fingerprint: ["unverified"] },
    );
    return json(500, { error: "not configured" });
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) return json(400, { error: "missing signature" });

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
    return json(500, { error: "not configured" });
  }

  // Verify the exact bytes Stripe signed: never re-serialised JSON.
  const payload = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(payload, signature, secret);
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
      return json(400, { error: "invalid signature" });
    }
    log.error("stripe_webhook.failed", { reason: "verify_failed" }, error, {
      fingerprint: ["unverified"],
    });
    return json(500, { error: "verification failed" });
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
    return json(200, { received: true, outcome: result.outcome });
  } catch (error) {
    log.error(
      "stripe_webhook.failed",
      { reason: "apply_failed", eventId: event.id, eventType: event.type },
      error,
      { fingerprint: [event.type] },
    );
    return json(500, { error: "processing failed" });
  }
}
