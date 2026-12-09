import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CartProduct } from "@/lib/cart-core";

// next/navigation's redirect throws; mimic that so control flow is real.
class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect ${url}`);
  }
}

const jar = vi.hoisted(() => new Map<string, string>());
const mocks = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; name: string; role: "customer"; createdAt: Date },
  getCartProducts: vi.fn(),
  closePendingCheckouts: vi.fn(),
  reserveOrder: vi.fn(),
  findRecentPurchaseInCart: vi.fn(),
  openCheckoutSession: vi.fn(),
  updateTag: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
vi.mock("next/cache", () => ({ updateTag: mocks.updateTag, refresh: mocks.refresh }));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({
  requireUser: async (next: string) => {
    if (!mocks.user) throw new Redirect(`/sign-in?next=${encodeURIComponent(next)}`);
    return mocks.user;
  },
}));
vi.mock("@/lib/cart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cart")>();
  const { reconcile } = await import("@/lib/cart-core");
  return {
    ...actual,
    getCartProducts: mocks.getCartProducts,
    // The real one calls the module-internal (unmocked) getCartProducts.
    saveReconciledCart: async () => {
      const cart = await actual.readCartCookie();
      const view = reconcile(cart, await mocks.getCartProducts(cart.lines.map((l) => l.slug)));
      await actual.writeCartCookie(view.cart);
      return view;
    },
  };
});
vi.mock("@/lib/checkout", async () => {
  class CheckoutRefusal extends Error {
    constructor(
      readonly messages: string[],
      readonly reason: "bag" | "other" = "other",
    ) {
      super(messages.join(" "));
    }
  }
  return {
    CheckoutRefusal,
    findRecentPurchaseInCart: mocks.findRecentPurchaseInCart,
    closePendingCheckouts: mocks.closePendingCheckouts,
    reserveOrder: mocks.reserveOrder,
    openCheckoutSession: mocks.openCheckoutSession,
  };
});

const { startCheckout } = await import("@/app/checkout/actions");
const { initialCheckoutState } = await import("@/lib/checkout-state");
const { CheckoutRefusal } = await import("@/lib/checkout");

const tote: CartProduct = { slug: "woven-leather-tote", name: "Woven Leather Tote", priceCents: 165000, stockQuantity: 2, sizes: null };
const setCart = (quantity: number) =>
  jar.set("cart", JSON.stringify({ v: 1, lines: [{ s: tote.slug, z: null, q: quantity, p: 1 }] }));

const form = (fields: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

const run = async (fields?: Record<string, string>) => {
  try {
    return { state: await startCheckout(initialCheckoutState, form(fields)) };
  } catch (error) {
    if (error instanceof Redirect) return { redirect: error.url };
    throw error;
  }
};

beforeEach(() => {
  jar.clear();
  vi.clearAllMocks();
  mocks.user = { id: "u1", email: "a@example.com", name: "A", role: "customer", createdAt: new Date() };
  mocks.getCartProducts.mockImplementation(async () => new Map([[tote.slug, tote]]));
  mocks.closePendingCheckouts.mockResolvedValue({ completedOrderId: null });
  mocks.findRecentPurchaseInCart.mockResolvedValue(null);
  mocks.reserveOrder.mockResolvedValue({ id: "order-1", slugs: [tote.slug] });
  mocks.openCheckoutSession.mockResolvedValue("https://checkout.stripe.com/c/pay/cs_test_1");
});

describe("startCheckout", () => {
  it("sends signed-out shoppers to sign in and back to the bag", async () => {
    mocks.user = null;
    setCart(1);
    expect(await run()).toEqual({ redirect: "/sign-in?next=%2Fcart" });
    expect(mocks.reserveOrder).not.toHaveBeenCalled();
  });

  it("refuses an empty bag without touching the database", async () => {
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, message: "Your bag is empty." });
    expect(mocks.getCartProducts).not.toHaveBeenCalled();
  });

  it("updates the bag instead of refusing forever when stock fell", async () => {
    setCart(3); // only 2 in stock
    const { state } = await run();
    expect(state).toMatchObject({ ok: false });
    expect(state!.message).toMatch(/^We updated your bag\. Only 2 Woven Leather Tote available right now/);
    expect(mocks.reserveOrder).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalled();
    // Saved as buyable now, so the next click goes through.
    expect(JSON.parse(jar.get("cart")!).lines).toEqual([{ s: tote.slug, z: null, q: 2 }]);
    expect(await run()).toEqual({ redirect: "https://checkout.stripe.com/c/pay/cs_test_1" });
  });

  it("drops a sold-out line the cart page can't show", async () => {
    const soldOut: CartProduct = { slug: "silk-scarf", name: "Silk Scarf", priceCents: 100, stockQuantity: 0, sizes: null };
    mocks.getCartProducts.mockImplementation(async () => new Map([[tote.slug, tote], [soldOut.slug, soldOut]]));
    jar.set("cart", JSON.stringify({ v: 1, lines: [{ s: tote.slug, z: null, q: 1 }, { s: soldOut.slug, z: null, q: 1 }] }));
    const { state } = await run();
    expect(state!.message).toContain("Silk Scarf is sold out right now.");
    expect(JSON.parse(jar.get("cart")!).lines).toEqual([{ s: tote.slug, z: null, q: 1 }]);
  });

  it("reserves from the cookie's lines only and redirects to Stripe", async () => {
    setCart(2);
    expect(await run()).toEqual({ redirect: "https://checkout.stripe.com/c/pay/cs_test_1" });
    expect(mocks.closePendingCheckouts).toHaveBeenCalledWith("u1", expect.any(Array));
    // The cookie's stray `p` (price) field never reaches reservation.
    expect(mocks.reserveOrder).toHaveBeenCalledWith(mocks.user, {
      lines: [{ slug: tote.slug, size: null, quantity: 2 }],
    });
    expect(mocks.updateTag).toHaveBeenCalledWith(`product:${tote.slug}`);
    // The bag stays until payment is confirmed.
    expect(jar.has("cart")).toBe(true);
  });

  it("asks before buying again when the open checkout was already paid", async () => {
    setCart(1);
    mocks.closePendingCheckouts.mockResolvedValue({ completedOrderId: "paid-order" });
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, href: "/account/orders/paid-order", confirm: true });
    expect(mocks.reserveOrder).not.toHaveBeenCalled();
    // The bag is left for the shopper to decide.
    expect(jar.has("cart")).toBe(true);
  });

  it("asks before buying again when these items were paid moments ago", async () => {
    setCart(1);
    mocks.findRecentPurchaseInCart.mockResolvedValue("paid-elsewhere");
    const { state } = await run();
    expect(state).toMatchObject({ href: "/account/orders/paid-elsewhere", confirm: true });
    expect(mocks.reserveOrder).not.toHaveBeenCalled();

    // Confirmed: goes ahead without asking again.
    expect(await run({ confirm: "repeat" })).toEqual({ redirect: "https://checkout.stripe.com/c/pay/cs_test_1" });
  });

  it("asks before reconciling, so a paid line that sold out still warns", async () => {
    setCart(1);
    // The paid order took the last unit, so reconciling would drop the line.
    mocks.getCartProducts.mockImplementation(async () => new Map([[tote.slug, { ...tote, stockQuantity: 0 }]]));
    mocks.findRecentPurchaseInCart.mockResolvedValue("paid-last-unit");
    const { state } = await run();
    expect(state).toMatchObject({ href: "/account/orders/paid-last-unit", confirm: true });
    // The bag was not touched before the shopper answered (still the raw cookie).
    expect(JSON.parse(jar.get("cart")!).lines).toEqual([{ s: tote.slug, z: null, q: 1, p: 1 }]);
    expect(mocks.getCartProducts).not.toHaveBeenCalled();
  });

    it("invalidates stock released before a later close failed", async () => {
    setCart(1);
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.closePendingCheckouts.mockImplementation(async (_id: string, released: string[]) => {
      released.push("released-earlier");
      throw new Error("stripe down");
    });
    await run();
    expect(mocks.updateTag).toHaveBeenCalledWith("product:released-earlier");
  });

  it("shows a refusal from the locked re-check", async () => {
    setCart(1);
    mocks.reserveOrder.mockRejectedValue(new CheckoutRefusal(["You already have a checkout in progress."]));
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, message: "You already have a checkout in progress." });
    expect(mocks.openCheckoutSession).not.toHaveBeenCalled();
  });

  it("answers inline when Stripe is unavailable", async () => {
    setCart(1);
    mocks.openCheckoutSession.mockRejectedValue(new Error("stripe down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, message: "Checkout is unavailable right now. Try again." });
    // Stock taken by the (now released) reservation is still invalidated.
    expect(mocks.updateTag).toHaveBeenCalledWith(`product:${tote.slug}`);
  });
});
