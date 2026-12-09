/** What `startCheckout` returns when it doesn't redirect to Stripe. */
export type CheckoutState = {
  ok: boolean;
  message: string;
  /** Changes on every submit so screen readers re-announce repeats. */
  at: number;
};

export const initialCheckoutState: CheckoutState = { ok: true, message: "", at: 0 };
