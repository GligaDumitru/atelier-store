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
vi.mock("@/lib/cart", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cart")>()),
  getCartProducts: mocks.getCartProducts,
}));
vi.mock("@/lib/checkout", async () => {
  class CheckoutRefusal extends Error {
    constructor(readonly messages: string[]) {
      super(messages.join(" "));
    }
  }
  return {
    CheckoutRefusal,
    closePendingCheckouts: mocks.closePendingCheckouts,
    reserveOrder: mocks.reserveOrder,
    openCheckoutSession: mocks.openCheckoutSession,
  };
});

const { startCheckout } = await import("@/app/checkout/actions");
const { CheckoutRefusal } = await import("@/lib/checkout");

const tote: CartProduct = { slug: "woven-leather-tote", name: "Woven Leather Tote", priceCents: 165000, stockQuantity: 2, sizes: null };
const setCart = (quantity: number) =>
  jar.set("cart", JSON.stringify({ v: 1, lines: [{ s: tote.slug, z: null, q: quantity, p: 1 }] }));

const run = async () => {
  try {
    return { state: await startCheckout() };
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
  mocks.closePendingCheckouts.mockResolvedValue({ slugs: [], completedOrderId: null });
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

  it("refuses when fresh stock no longer covers the bag", async () => {
    setCart(3); // only 2 in stock
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, message: "Your bag has changed. Review it and try again." });
    expect(mocks.reserveOrder).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("reserves from the cookie's lines only and redirects to Stripe", async () => {
    setCart(2);
    expect(await run()).toEqual({ redirect: "https://checkout.stripe.com/c/pay/cs_test_1" });
    expect(mocks.closePendingCheckouts).toHaveBeenCalledWith("u1");
    // The cookie's stray `p` (price) field never reaches reservation.
    expect(mocks.reserveOrder).toHaveBeenCalledWith(mocks.user, {
      lines: [{ slug: tote.slug, size: null, quantity: 2 }],
    });
    expect(mocks.updateTag).toHaveBeenCalledWith(`product:${tote.slug}`);
    // The bag stays until payment is confirmed.
    expect(jar.has("cart")).toBe(true);
  });

  it("stops a second purchase when the open checkout was already paid", async () => {
    setCart(1);
    mocks.closePendingCheckouts.mockResolvedValue({ slugs: [], completedOrderId: "paid-order" });
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, href: "/account/orders/paid-order" });
    expect(mocks.reserveOrder).not.toHaveBeenCalled();
    // The bag is left for the shopper to decide.
    expect(jar.has("cart")).toBe(true);
  });

  it("shows a refusal from the locked re-check", async () => {
    setCart(1);
    mocks.reserveOrder.mockRejectedValue(new CheckoutRefusal(["An item in your bag just sold out."]));
    const { state } = await run();
    expect(state).toMatchObject({ ok: false, message: "An item in your bag just sold out." });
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
