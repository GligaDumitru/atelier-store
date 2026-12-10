// Stripe sends the shopper here after a completed checkout.
//
// Reaching this URL proves nothing — anyone can type it, and the session id in
// it is only a lookup key. The order is looked up for the signed-in owner,
// then Stripe's API is asked (server-to-server) what really happened. Even a
// "complete" answer only moves the order to `processing`; `paid` is set by
// the Stripe webhook, never by this page.
//
// It is a GET because Stripe's success redirect is a GET. Another site can
// send a signed-in shopper here, but all that can do is record what Stripe
// itself reports about the shopper's own order and take those items out of
// their bag, which is what the visit is for. Tested in
// tests/checkout-routes.test.ts.

import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { removePurchasedFromCart } from "@/lib/cart";
import {
  findOrderBySession,
  orderLines,
  recordCompletedSession,
} from "@/lib/checkout";
import { isCheckoutSessionId } from "@/lib/checkout-core";
import { log } from "@/lib/log";
import { requireUser } from "@/lib/session";
import { getStripe } from "@/lib/stripe";

export async function GET(request: NextRequest) {
  const sessionId = request.nextUrl.searchParams.get("session_id");
  const user = await requireUser(
    `/checkout/complete?session_id=${encodeURIComponent(sessionId ?? "")}`,
  );
  if (!isCheckoutSessionId(sessionId)) redirect("/account");

  const order = await findOrderBySession(user.id, sessionId);
  if (!order) redirect("/account");

  // Already past checkout (confirmed by an earlier visit or the webhook).
  let complete = ["processing", "paid", "needs_review"].includes(order.status);
  if (order.status === "pending") {
    try {
      const session = await getStripe().checkout.sessions.retrieve(sessionId);
      if (session.status === "complete") {
        await recordCompletedSession(order, session, "checkout_complete");
        complete = true;
      }
    } catch (error) {
      // The order page still shows the current state; the webhook catches up.
      log.error("checkout.confirm_failed", { orderId: order.id }, error);
    }
  }

  // These items were bought (or are being paid for): take them out of the
  // bag, once, keeping anything added since checkout started. Stock was
  // already taken by the reservation, so nothing else changes here.
  if (complete) {
    try {
      await removePurchasedFromCart(order.id, await orderLines(order.id));
    } catch (error) {
      log.error("checkout.bag_update_failed", { orderId: order.id }, error);
    }
  }

  redirect(`/account/orders/${order.id}`);
}
