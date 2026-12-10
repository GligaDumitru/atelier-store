// Stripe sends the shopper here when they leave Checkout ("Back").
//
// Their open order is closed straight away so the stock it reserved goes back
// on sale, instead of waiting ~30 minutes for the session to expire. If Stripe
// says the session actually completed (paid in another tab), it is recorded
// as such and nothing is restocked. The bag cookie is untouched either way.
//
// It is a GET because Stripe's cancel redirect is a GET, so it can't rely on
// a form post's origin check. What stands in for one: the order id in the
// URL is a random UUID only the shopper's own cancel link carries, it must
// belong to the signed-in user, and the order must still be `pending`. The
// worst another site could do with a leaked link is end that shopper's open
// checkout, which they can restart. Tested in tests/checkout-routes.test.ts.

import { revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { closeCheckout, findOrderForUser } from "@/lib/checkout";
import { isOrderId } from "@/lib/checkout-core";
import { log } from "@/lib/log";
import { requireUser } from "@/lib/session";

export async function GET(request: NextRequest) {
  const orderId = request.nextUrl.searchParams.get("order");
  // Come back here after signing in, so the checkout is still closed.
  const user = await requireUser(
    `/checkout/cancel?order=${encodeURIComponent(orderId ?? "")}`,
  );
  if (!isOrderId(orderId)) redirect("/cart");

  // Only the owner's own, still-open order can be closed from here.
  const order = await findOrderForUser(user.id, orderId);
  if (!order || order.status !== "pending") redirect("/cart");

  // Only claim "cancelled" once Stripe confirmed the session can't be paid.
  let destination = "/cart";
  try {
    const { outcome, slugs } = await closeCheckout(order);
    if (outcome === "released") destination = "/cart?checkout=cancelled";
    if (outcome === "completed") destination = `/account/orders/${order.id}`;
    for (const slug of slugs) revalidateTag(`product:${slug}`, { expire: 0 });
    if (slugs.length > 0) revalidateTag("products", { expire: 0 });
  } catch (error) {
    // The session still expires on its own; the webhook returns the stock.
    log.error("checkout.close_failed", { orderId: order.id }, error);
  }

  redirect(destination);
}
