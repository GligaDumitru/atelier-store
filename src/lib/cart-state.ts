/** What every cart action returns; safe to import from client components. */
export type CartActionState = {
  ok: boolean;
  message: string;
  /** Units in the bag afterwards. */
  count: number;
  /** Changes on every submit so screen readers re-announce repeats. */
  at: number;
};

export const initialCartState: CartActionState = {
  ok: true,
  message: "",
  count: 0,
  at: 0,
};
