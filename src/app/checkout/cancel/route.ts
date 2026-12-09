// Stripe sends the shopper here when they leave Checkout ("Back").
//
// Their open order is closed straight away so the stock it reserved goes back
// on sale, instead of waiting ~30 minutes for the session to expire. If Stripe
// says the session actually completed (paid in another tab), it is recorded
// as such and nothing is restocked. The bag cookie is untouched either way.

import { revalidateTag } from "next/cache";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { closeCheckout, findOrderForUser } from "@/lib/checkout";
import { isOrderId } from "@/lib/checkout-core";
import { requireUser } from "@/lib/session";

export async function GET(request: NextRequest) {
  const orderId = request.nextUrl.searchParams.get("order");
  const user = await requireUser("/cart");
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
    console.error("[checkout] could not close checkout", order.id, error);
  }

  redirect(destination);
}
