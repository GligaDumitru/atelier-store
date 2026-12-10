/** What `startCheckout` returns when it doesn't redirect to Stripe. */
export type CheckoutState = {
  ok: boolean;
  message: string;
  /** Changes on every submit so screen readers re-announce repeats. */
  at: number;
  /** Where to look instead, e.g. an order paid in another tab. */
  href?: string;
  /**
   * The paid order the shopper was warned about. The next submit sends it
   * back as confirmation, which covers that order only.
   */
  confirm?: string;
};

export const initialCheckoutState: CheckoutState = {
  ok: true,
  message: "",
  at: 0,
};
