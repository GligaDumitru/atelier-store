/** What `startCheckout` returns when it doesn't redirect to Stripe. */
export type CheckoutState = {
  ok: boolean;
  message: string;
  /** Changes on every submit so screen readers re-announce repeats. */
  at: number;
  /** Where to look instead, e.g. an order paid in another tab. */
  href?: string;
  /** The next submit should confirm buying the same items again. */
  confirm?: boolean;
};

export const initialCheckoutState: CheckoutState = { ok: true, message: "", at: 0 };
