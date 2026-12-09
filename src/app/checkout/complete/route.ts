// Stripe sends the shopper here after a completed checkout.
//
// Reaching this URL proves nothing — anyone can type it, and the session id in
// it is only a lookup key. The order is looked up for the signed-in owner,
// then Stripe's API is asked (server-to-server) what really happened. Even a
// "complete" answer only moves the order to `processing`; `paid` is set by
// the Stripe webhook, never by this page.

import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { emptyCart } from "@/lib/cart-core";
import { writeCartCookie } from "@/lib/cart";
import { findOrderBySession, recordCompletedSession } from "@/lib/checkout";
import { isCheckoutSessionId } from "@/lib/checkout-core";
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
        await recordCompletedSession(order, session);
        complete = true;
      }
    } catch (error) {
      // The order page still shows the current state; the webhook catches up.
      console.error("[checkout] could not confirm session", order.id, error);
    }
  }

  // The bag was bought (or is being paid for): empty it. Stock was already
  // taken by the reservation, so nothing else changes here.
  if (complete) {
    await writeCartCookie(emptyCart());
  }

  redirect(`/account/orders/${order.id}`);
}
