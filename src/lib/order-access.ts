// The one way a page loads a single order: the signed-in customer's own, or
// a 404. Kept apart from `orders.ts` so tests can check this boundary with
// the database mocked out.

import "server-only";
import { notFound } from "next/navigation";
import { isOrderId } from "@/lib/checkout-core";
import { getOrderForUser, type Order } from "@/lib/orders";
import { requireUser } from "@/lib/session";

/**
 * Redirects to sign-in without a session, and 404s for a malformed id or an
 * order that belongs to someone else. "Not yours" and "doesn't exist" look
 * the same, so order ids can't be probed. Ownership is decided in SQL by the
 * session's user id; nothing from the request picks the owner.
 */
export async function requireOwnOrder(orderId: string): Promise<Order> {
  const user = await requireUser(
    `/account/orders/${encodeURIComponent(orderId)}`,
  );
  if (!isOrderId(orderId)) notFound();

  const order = await getOrderForUser(user.id, orderId);
  if (!order) notFound();
  return order;
}
