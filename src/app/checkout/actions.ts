"use server";

// Starts Stripe Checkout for the signed-in shopper's bag.
//
// The bag comes from the cart cookie (untrusted, only slugs, sizes and
// quantities) and every price, total and stock figure from PostgreSQL. The
// form sends one thing — the id of a paid order the shopper confirmed buying
// the same items again after — which changes no price or quantity. Stock is
// checked twice: a fresh read before anything is written, then again under
// row locks while it is reserved.
import { refresh, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import {
  getCartProducts,
  readCartCookie,
  saveReconciledCart,
} from "@/lib/cart";
import { reconcile } from "@/lib/cart-core";
import {
  CheckoutRefusal,
  closePendingCheckouts,
  findRecentPurchaseInCart,
  openCheckoutSession,
  reserveOrder,
} from "@/lib/checkout";
import { isOrderId } from "@/lib/checkout-core";
import type { CheckoutState } from "@/lib/checkout-state";
import { log } from "@/lib/log";
import { requireUser } from "@/lib/session";

const UNAVAILABLE = "Checkout is unavailable right now. Try again.";

const refuse = (
  message: string,
  extra: Partial<CheckoutState> = {},
): CheckoutState => ({
  ok: false,
  message,
  at: Date.now(),
  ...extra,
});

const alreadyPaid = (orderId: string): CheckoutState =>
  refuse(
    "You've just paid for these items. Check that order before buying them again.",
    {
      href: `/account/orders/${orderId}`,
      confirm: orderId,
    },
  );

/**
 * The bag can't be bought as it stands: save what can be bought right now
 * (so the shopper is never stuck with lines /cart can't show) and say what
 * changed. The next click checks out the updated bag.
 */
async function updatedBag(fallback: string): Promise<CheckoutState> {
  refresh(); // re-render /cart with the saved bag
  try {
    const view = await saveReconciledCart();
    if (view.lines.length === 0)
      return refuse("Nothing in your bag is available right now.");
    const changes = view.notices.length > 0 ? `${view.notices.join(" ")} ` : "";
    return refuse(
      `We updated your bag. ${changes}Review it and check out again.`,
    );
  } catch (error) {
    log.error("checkout.bag_update_failed", {}, error);
    return refuse(fallback);
  }
}

export async function startCheckout(
  _previous: CheckoutState,
  formData: FormData,
): Promise<CheckoutState> {
  // Server actions are public endpoints: check here, not in the page.
  const user = await requireUser("/cart");
  // The paid order the shopper chose to buy again anyway, if any. It only
  // silences the warning about that same order, never a different one.
  const confirmValue = formData.get("confirm");
  const confirmedOrderId =
    typeof confirmValue === "string" && isOrderId(confirmValue)
      ? confirmValue
      : null;

  const cart = await readCartCookie();
  if (cart.lines.length === 0) return refuse("Your bag is empty.");

  // 0. Paid for these same items moments ago (e.g. in a tab that never
  //    reached the success page)? Ask before anything else — before the bag
  //    is reconciled, because the paid order's own stock decrement can make
  //    reconciling drop or clamp exactly those lines.
  try {
    const paidOrderId = await findRecentPurchaseInCart(
      user.id,
      cart,
      confirmedOrderId,
    );
    if (paidOrderId) return alreadyPaid(paidOrderId);
  } catch (error) {
    log.error("checkout.recent_order_read_failed", { userId: user.id }, error);
    return refuse(UNAVAILABLE);
  }

  // 1. Fresh (uncached) read: if the bag can't be bought exactly as shown,
  //    update it and let the shopper review before anything is reserved.
  try {
    const view = reconcile(
      cart,
      await getCartProducts(cart.lines.map((line) => line.slug)),
    );
    if (view.notices.length > 0 || view.lines.length === 0) {
      return updatedBag("Your bag has changed. Review it and try again.");
    }
  } catch (error) {
    log.error("checkout.product_read_failed", { userId: user.id }, error);
    return refuse(UNAVAILABLE);
  }

  let url: string;
  const changed: string[] = [];
  try {
    // 2. One open checkout per shopper: close (and restock) any earlier one.
    const { completedOrderId } = await closePendingCheckouts(user.id, changed);

    // 3. The open checkout turned out to be paid already: same question.
    if (completedOrderId && completedOrderId !== confirmedOrderId) {
      invalidate(changed);
      return alreadyPaid(completedOrderId);
    }

    // 4. Lock, re-check and reserve stock; write the order from DB prices.
    const order = await reserveOrder(user, cart);
    changed.push(...order.slugs);
    // 5. Stripe session priced from the order rows.
    url = await openCheckoutSession(order);
  } catch (error) {
    invalidate(changed);
    if (error instanceof CheckoutRefusal) {
      // Stock moved between the fresh read and the locked one.
      if (error.reason === "bag") return updatedBag(error.message);
      refresh();
      return refuse(error.message);
    }
    log.error("checkout.start_failed", { userId: user.id }, error);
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
