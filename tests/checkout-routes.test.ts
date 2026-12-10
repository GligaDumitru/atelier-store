// The two pages Stripe sends shoppers back to: /checkout/complete (success
// URL) and /checkout/cancel (cancel URL). Both are GET route handlers because
// Stripe redirects with GET. These tests pin down what makes that safe: the
// signed-in owner is required, ids are validated, only the owner's own order
// is touched, complete never sets `paid`, and the bag is emptied once.

import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// next/navigation's redirect throws; mimic that so control flow is real.
class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect ${url}`);
  }
}

const jar = vi.hoisted(() => new Map<string, string>());
const mocks = vi.hoisted(() => ({
  user: null as null | { id: string },
  findOrderBySession: vi.fn(),
  findOrderForUser: vi.fn(),
  orderLines: vi.fn(),
  recordCompletedSession: vi.fn(),
  closeCheckout: vi.fn(),
  retrieve: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));
vi.mock("next/cache", () => ({ revalidateTag: mocks.revalidateTag }));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({
  requireUser: async (next: string) => {
    if (!mocks.user)
      throw new Redirect(`/sign-in?next=${encodeURIComponent(next)}`);
    return mocks.user;
  },
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({ checkout: { sessions: { retrieve: mocks.retrieve } } }),
}));
vi.mock("@/lib/checkout", () => ({
  findOrderBySession: mocks.findOrderBySession,
  findOrderForUser: mocks.findOrderForUser,
  orderLines: mocks.orderLines,
  recordCompletedSession: mocks.recordCompletedSession,
  closeCheckout: mocks.closeCheckout,
}));

const complete = await import("@/app/checkout/complete/route");
const cancel = await import("@/app/checkout/cancel/route");

const ORDER = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const SESSION = "cs_test_a1B2c3";

const request = (path: string) =>
  ({
    nextUrl: new URL(path, "http://127.0.0.1:3000"),
  }) as unknown as NextRequest;

/** Runs a route handler and returns where it redirected. */
const visit = async (
  handler: (request: NextRequest) => Promise<unknown>,
  path: string,
) => {
  try {
    await handler(request(path));
  } catch (error) {
    if (error instanceof Redirect) return error.url;
    throw error;
  }
  throw new Error("handler did not redirect");
};

const bag = (...lines: [string, number][]) =>
  jar.set(
    "cart",
    JSON.stringify({ v: 1, lines: lines.map(([s, q]) => ({ s, z: null, q })) }),
  );
const bagLines = () =>
  jar.has("cart") ? JSON.parse(jar.get("cart")!).lines : [];

const openOrder = (status = "pending") => ({
  id: ORDER,
  status,
  totalCents: 1000,
  currency: "usd",
  stripeCheckoutSessionId: SESSION,
  createdAt: new Date(),
});

beforeEach(() => {
  jar.clear();
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.user = { id: "u1" };
  mocks.orderLines.mockResolvedValue([
    { slug: "tote", size: null, quantity: 1 },
  ]);
});

describe("GET /checkout/complete", () => {
  it("sends a signed-out shopper to sign in and back to this exact page", async () => {
    mocks.user = null;
    expect(
      await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`),
    ).toBe(
      `/sign-in?next=${encodeURIComponent(`/checkout/complete?session_id=${SESSION}`)}`,
    );
    expect(mocks.findOrderBySession).not.toHaveBeenCalled();
  });

  it.each([
    "",
    "?session_id=",
    "?session_id=not-a-session",
    "?session_id=cs_test_%27--",
  ])("ignores a malformed session id (%s)", async (query) => {
    expect(await visit(complete.GET, `/checkout/complete${query}`)).toBe(
      "/account",
    );
    expect(mocks.findOrderBySession).not.toHaveBeenCalled();
    expect(mocks.retrieve).not.toHaveBeenCalled();
  });

  it("looks the session up only among the shopper's own orders", async () => {
    // Someone else's session id, typed into the URL: not found for this user.
    mocks.findOrderBySession.mockResolvedValue(undefined);
    bag(["tote", 1]);
    expect(
      await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`),
    ).toBe("/account");
    expect(mocks.findOrderBySession).toHaveBeenCalledWith("u1", SESSION);
    expect(mocks.retrieve).not.toHaveBeenCalled();
    expect(bagLines()).toEqual([{ s: "tote", z: null, q: 1 }]);
  });

  it("records a session Stripe calls complete, never as paid, and empties the bag once", async () => {
    const order = openOrder();
    const session = { id: SESSION, status: "complete" };
    mocks.findOrderBySession.mockResolvedValue(order);
    mocks.retrieve.mockResolvedValue(session);
    bag(["tote", 1], ["scarf", 2]);

    expect(
      await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`),
    ).toBe(`/account/orders/${ORDER}`);
    expect(mocks.retrieve).toHaveBeenCalledWith(SESSION);
    // recordCompletedSession moves pending => processing at most (DB-tested).
    expect(mocks.recordCompletedSession).toHaveBeenCalledWith(
      order,
      session,
      "checkout_complete",
    );
    expect(bagLines()).toEqual([{ s: "scarf", z: null, q: 2 }]);

    // The shopper adds the tote again, then revisits the page: it stays.
    bag(["tote", 1], ["scarf", 2]);
    mocks.findOrderBySession.mockResolvedValue(openOrder("processing"));
    await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`);
    expect(bagLines()).toEqual([
      { s: "tote", z: null, q: 1 },
      { s: "scarf", z: null, q: 2 },
    ]);
  });

  it("leaves an order whose session isn't complete, and the bag, alone", async () => {
    mocks.findOrderBySession.mockResolvedValue(openOrder());
    mocks.retrieve.mockResolvedValue({ id: SESSION, status: "open" });
    bag(["tote", 1]);
    expect(
      await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`),
    ).toBe(`/account/orders/${ORDER}`);
    expect(mocks.recordCompletedSession).not.toHaveBeenCalled();
    expect(bagLines()).toEqual([{ s: "tote", z: null, q: 1 }]);
  });

  it("still shows the order when Stripe can't be reached; the webhook catches up", async () => {
    mocks.findOrderBySession.mockResolvedValue(openOrder());
    mocks.retrieve.mockRejectedValue(new Error("stripe down"));
    bag(["tote", 1]);
    expect(
      await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`),
    ).toBe(`/account/orders/${ORDER}`);
    expect(mocks.recordCompletedSession).not.toHaveBeenCalled();
    expect(bagLines()).toEqual([{ s: "tote", z: null, q: 1 }]);
  });

  it.each(["processing", "paid", "needs_review"])(
    "doesn't ask Stripe again for a %s order, but empties the bag",
    async (status) => {
      mocks.findOrderBySession.mockResolvedValue(openOrder(status));
      bag(["tote", 1]);
      expect(
        await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`),
      ).toBe(`/account/orders/${ORDER}`);
      expect(mocks.retrieve).not.toHaveBeenCalled();
      expect(mocks.recordCompletedSession).not.toHaveBeenCalled();
      expect(bagLines()).toEqual([]);
    },
  );

  it.each(["expired", "cancelled", "failed"])(
    "leaves the bag for a %s order",
    async (status) => {
      mocks.findOrderBySession.mockResolvedValue(openOrder(status));
      bag(["tote", 1]);
      await visit(complete.GET, `/checkout/complete?session_id=${SESSION}`);
      expect(mocks.retrieve).not.toHaveBeenCalled();
      expect(bagLines()).toEqual([{ s: "tote", z: null, q: 1 }]);
    },
  );
});

describe("GET /checkout/cancel", () => {
  it("sends a signed-out shopper to sign in, then back to close the checkout", async () => {
    mocks.user = null;
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      `/sign-in?next=${encodeURIComponent(`/checkout/cancel?order=${ORDER}`)}`,
    );
    expect(mocks.findOrderForUser).not.toHaveBeenCalled();
  });

  it.each(["", "?order=", "?order=42", `?order=${ORDER.toUpperCase()}`])(
    "ignores a malformed order id (%s)",
    async (query) => {
      expect(await visit(cancel.GET, `/checkout/cancel${query}`)).toBe("/cart");
      expect(mocks.findOrderForUser).not.toHaveBeenCalled();
    },
  );

  it("only closes the shopper's own order", async () => {
    mocks.findOrderForUser.mockResolvedValue(undefined);
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      "/cart",
    );
    expect(mocks.findOrderForUser).toHaveBeenCalledWith("u1", ORDER);
    expect(mocks.closeCheckout).not.toHaveBeenCalled();
  });

  it.each([
    "processing",
    "paid",
    "needs_review",
    "expired",
    "cancelled",
    "failed",
  ])("does nothing to a %s order", async (status) => {
    mocks.findOrderForUser.mockResolvedValue(openOrder(status));
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      "/cart",
    );
    expect(mocks.closeCheckout).not.toHaveBeenCalled();
  });

  it("closes an open checkout, restocks and says so", async () => {
    const order = openOrder();
    mocks.findOrderForUser.mockResolvedValue(order);
    mocks.closeCheckout.mockResolvedValue({
      outcome: "released",
      slugs: ["tote", "scarf"],
    });
    bag(["tote", 1]);
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      "/cart?checkout=cancelled",
    );
    expect(mocks.closeCheckout).toHaveBeenCalledWith(order);
    expect(mocks.revalidateTag).toHaveBeenCalledWith("product:tote", {
      expire: 0,
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("product:scarf", {
      expire: 0,
    });
    expect(mocks.revalidateTag).toHaveBeenCalledWith("products", { expire: 0 });
    // The bag is untouched: the shopper only left Stripe's page.
    expect(bagLines()).toEqual([{ s: "tote", z: null, q: 1 }]);
  });

  it("shows the order when Stripe says it was paid in another tab", async () => {
    mocks.findOrderForUser.mockResolvedValue(openOrder());
    mocks.closeCheckout.mockResolvedValue({ outcome: "completed", slugs: [] });
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      `/account/orders/${ORDER}`,
    );
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("doesn't claim cancelled while the session is still open", async () => {
    mocks.findOrderForUser.mockResolvedValue(openOrder());
    mocks.closeCheckout.mockResolvedValue({ outcome: "open", slugs: [] });
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      "/cart",
    );
  });

  it("falls back to the bag when closing fails; the session expires on its own", async () => {
    mocks.findOrderForUser.mockResolvedValue(openOrder());
    mocks.closeCheckout.mockRejectedValue(new Error("stripe down"));
    expect(await visit(cancel.GET, `/checkout/cancel?order=${ORDER}`)).toBe(
      "/cart",
    );
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });
});
