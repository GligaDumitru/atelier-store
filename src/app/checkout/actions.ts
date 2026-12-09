"use server";

// Starts Stripe Checkout for the signed-in shopper's bag.
//
// The form sends nothing: the bag comes from the cart cookie (untrusted, only
// slugs, sizes and quantities) and every price, total and stock figure from
// PostgreSQL. Stock is checked twice — a fresh read before anything is
// written, then again under row locks while it is reserved.

import { refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { getCartProducts, readCartCookie } from "@/lib/cart";
import { reconcile } from "@/lib/cart-core";
import {
  CheckoutRefusal,
  closePendingCheckouts,
  openCheckoutSession,
  reserveOrder,
} from "@/lib/checkout";
import type { CheckoutState } from "@/lib/checkout-state";
import { requireUser } from "@/lib/session";

const UNAVAILABLE = "Checkout is unavailable right now. Try again.";

const refuse = (message: string): CheckoutState => ({
  ok: false,
  message,
  at: Date.now(),
});

// Takes no arguments: nothing the form could send is trusted.
export async function startCheckout(): Promise<CheckoutState> {
  // Server actions are public endpoints: check here, not in the page.
  const user = await requireUser("/cart");

  const cart = await readCartCookie();
  if (cart.lines.length === 0) return refuse("Your bag is empty.");

  // 1. Fresh (uncached) read: refuse before touching anything if the bag
  //    can't be bought exactly as shown.
  try {
    const view = reconcile(cart, await getCartProducts(cart.lines.map((l) => l.slug)));
    if (view.notices.length > 0 || view.lines.length === 0) {
      refresh(); // re-render /cart so its notices show what changed
      return refuse("Your bag has changed. Review it and try again.");
    }
  } catch (error) {
    console.error("[checkout] product read failed", error);
    return refuse(UNAVAILABLE);
  }

  let url: string;
  const changed: string[] = [];
  try {
    // 2. One open checkout per shopper: close (and restock) any earlier one.
    const closed = await closePendingCheckouts(user.id);
    changed.push(...closed.slugs);
    if (closed.completedOrderId) {
      // Paid in another tab without reaching the success page. Don't open a
      // second payment for the same bag behind the shopper's back.
      invalidate(changed);
      return {
        ...refuse("You've just paid for an order in another tab. Check it before buying again."),
        href: `/account/orders/${closed.completedOrderId}`,
      };
    }
    // 3. Lock, re-check and reserve stock; write the order from DB prices.
    const order = await reserveOrder(user, cart);
    changed.push(...order.slugs);
    // 4. Stripe session priced from the order rows.
    url = await openCheckoutSession(order);
  } catch (error) {
    invalidate(changed);
    if (error instanceof CheckoutRefusal) {
      refresh();
      return refuse(error.message);
    }
    console.error("[checkout] could not start checkout", error);
    return refuse(UNAVAILABLE);
  }

  invalidate(changed);
  redirect(url);
}

/** Catalogue pages cache stock for minutes; drop what this request changed. */
function invalidate(slugs: string[]) {
  for (const slug of new Set(slugs)) updateTag(`product:${slug}`);
  if (slugs.length > 0) updateTag("products");
}
