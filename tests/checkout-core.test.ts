import { describe, expect, it } from "vitest";
import type { Cart } from "@/lib/cart-core";
import {
  draftOrder,
  isCheckoutSessionId,
  isOrderId,
  MAX_ORDER_CENTS,
  mayHaveCreatedSession,
  planTransition,
  sessionMatchesOrder,
  SHIPPING_CENTS,
  toStripeLineItems,
  type LockedProduct,
} from "@/lib/checkout-core";

const locked = (...rows: LockedProduct[]) =>
  new Map(rows.map((row) => [row.slug, row]));

const tote: LockedProduct = {
  id: 1,
  slug: "woven-leather-tote",
  name: "Woven Leather Tote",
  priceCents: 165000,
  stockQuantity: 3,
  sizes: null,
};
const belt: LockedProduct = {
  id: 2,
  slug: "braided-belt",
  name: "Braided Belt",
  priceCents: 42000,
  stockQuantity: 3,
  sizes: ["85", "90"],
};

const cart = (...lines: [string, string | null, number][]): Cart => ({
  lines: lines.map(([slug, size, quantity]) => ({ slug, size, quantity })),
});

describe("draftOrder", () => {
  it("prices every line from the database rows", () => {
    const result = draftOrder(
      cart(
        ["woven-leather-tote", null, 2],
        ["braided-belt", "85", 1],
        ["braided-belt", "90", 1],
      ),
      locked(tote, belt),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.draft.lines).toEqual([
      {
        productId: 1,
        slug: "woven-leather-tote",
        name: "Woven Leather Tote",
        size: null,
        unitPriceCents: 165000,
        quantity: 2,
        lineTotalCents: 330000,
      },
      {
        productId: 2,
        slug: "braided-belt",
        name: "Braided Belt",
        size: "85",
        unitPriceCents: 42000,
        quantity: 1,
        lineTotalCents: 42000,
      },
      {
        productId: 2,
        slug: "braided-belt",
        name: "Braided Belt",
        size: "90",
        unitPriceCents: 42000,
        quantity: 1,
        lineTotalCents: 42000,
      },
    ]);
    expect(result.draft.subtotalCents).toBe(414000);
    expect(result.draft.totalCents).toBe(414000 + SHIPPING_CENTS);
    // Stock is per product, so both belt sizes reserve from one row.
    expect([...result.draft.reservations]).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it("uses the current price, whatever the shopper saw before", () => {
    const repriced = { ...tote, priceCents: 170000 };
    const result = draftOrder(
      cart(["woven-leather-tote", null, 1]),
      locked(repriced),
    );
    expect(result.ok && result.draft.totalCents).toBe(170000);
  });

  it("refuses instead of clamping when stock fell below the bag", () => {
    const result = draftOrder(
      cart(["braided-belt", "85", 2], ["braided-belt", "90", 2]),
      locked(belt),
    );
    expect(result).toEqual({
      ok: false,
      messages: [
        "Only 3 Braided Belt available right now — quantity adjusted.",
      ],
      reason: "bag",
    });
  });

  it("refuses sold-out, deleted and no-longer-offered lines", () => {
    expect(
      draftOrder(
        cart(["woven-leather-tote", null, 1]),
        locked({ ...tote, stockQuantity: 0 }),
      ).ok,
    ).toBe(false);
    expect(draftOrder(cart(["gone", null, 1]), locked(tote)).ok).toBe(false);
    expect(draftOrder(cart(["braided-belt", "100", 1]), locked(belt)).ok).toBe(
      false,
    );
  });

  it("refuses an empty bag", () => {
    expect(draftOrder({ lines: [] }, locked(tote))).toEqual({
      ok: false,
      messages: ["Your bag is empty."],
      reason: "bag",
    });
  });

  it("refuses a total over what one payment can take, before it can overflow", () => {
    const top = { ...tote, priceCents: 99_999_999, stockQuantity: 100 };
    // One line at the maximum price is fine.
    expect(
      draftOrder(cart(["woven-leather-tote", null, 1]), locked(top)).ok,
    ).toBe(true);
    // Three would be about 3e9 cents, past both Stripe's limit and int4.
    const result = draftOrder(
      cart(["woven-leather-tote", null, 3]),
      locked(top),
    );
    expect(result).toMatchObject({ ok: false, reason: "too-large" });
    expect(!result.ok && result.messages[0]).toMatch(/over \$999,999\.99/);
    // Exactly at the limit is allowed.
    const exact = {
      ...tote,
      priceCents: MAX_ORDER_CENTS / 9,
      stockQuantity: 100,
    };
    expect(
      draftOrder(cart(["woven-leather-tote", null, 9]), locked(exact)).ok,
    ).toBe(true);
  });
});

describe("toStripeLineItems", () => {
  it("sends our stored amounts and names the size", () => {
    expect(
      toStripeLineItems([
        {
          name: "Braided Belt",
          size: "85",
          unitPriceCents: 42000,
          quantity: 2,
        },
        { name: "Tote", size: null, unitPriceCents: 100, quantity: 1 },
      ]),
    ).toEqual([
      {
        quantity: 2,
        price_data: {
          currency: "usd",
          unit_amount: 42000,
          product_data: { name: "Braided Belt — Size 85" },
        },
      },
      {
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: 100,
          product_data: { name: "Tote" },
        },
      },
    ]);
  });
});

describe("sessionMatchesOrder", () => {
  const order = { id: "o1", totalCents: 5000, currency: "usd" };
  it("accepts the session Stripe made for this order", () => {
    expect(
      sessionMatchesOrder(
        { clientReferenceId: "o1", amountTotal: 5000, currency: "usd" },
        order,
      ),
    ).toBe(true);
  });
  it.each([
    { clientReferenceId: "o2", amountTotal: 5000, currency: "usd" },
    { clientReferenceId: "o1", amountTotal: 4999, currency: "usd" },
    { clientReferenceId: "o1", amountTotal: 5000, currency: "eur" },
    { clientReferenceId: null, amountTotal: null, currency: null },
  ])("rejects %o", (facts) => {
    expect(sessionMatchesOrder(facts, order)).toBe(false);
  });
});

describe("id guards", () => {
  it("accepts only Stripe session ids and UUID order ids", () => {
    expect(isCheckoutSessionId("cs_test_a1B2c3")).toBe(true);
    expect(isCheckoutSessionId("cs_test_a1'; drop")).toBe(false);
    expect(isCheckoutSessionId(null)).toBe(false);
    expect(isOrderId("3f2b8a9e-1c4d-4e5f-8a6b-7c8d9e0f1a2b")).toBe(true);
    expect(isOrderId("../admin")).toBe(false);
  });
});

describe("mayHaveCreatedSession", () => {
  const stripeError = (type: string, statusCode?: number) =>
    Object.assign(new Error(type), { type, statusCode });

  it("treats timeouts, dropped connections and server errors as maybe made", () => {
    expect(mayHaveCreatedSession(stripeError("StripeConnectionError"))).toBe(
      true,
    );
    expect(mayHaveCreatedSession(stripeError("StripeAPIError", 500))).toBe(
      true,
    );
    expect(mayHaveCreatedSession(stripeError("StripeAPIError", 503))).toBe(
      true,
    );
  });

  it("treats refusals and our own errors as nothing made", () => {
    expect(
      mayHaveCreatedSession(stripeError("StripeInvalidRequestError", 400)),
    ).toBe(false);
    expect(
      mayHaveCreatedSession(stripeError("StripeIdempotencyError", 400)),
    ).toBe(false);
    expect(mayHaveCreatedSession(stripeError("StripeAPIError", 409))).toBe(
      false,
    );
    expect(mayHaveCreatedSession(stripeError("StripeAPIError"))).toBe(false);
    expect(
      mayHaveCreatedSession(new Error("STRIPE_SECRET_KEY is not set")),
    ).toBe(false);
    expect(mayHaveCreatedSession(undefined)).toBe(false);
    expect(mayHaveCreatedSession(null)).toBe(false);
    expect(mayHaveCreatedSession("StripeConnectionError")).toBe(false);
    expect(
      mayHaveCreatedSession({ type: "StripeAPIError", statusCode: "500" }),
    ).toBe(false);
  });
});

describe("planTransition", () => {
  const order = { id: "o1", totalCents: 5000, currency: "usd" };
  const session = (
    paymentStatus: string,
    overrides: Partial<{
      amountTotal: number;
      paymentIntentId: string | null;
    }> = {},
  ) => ({
    clientReferenceId: "o1",
    amountTotal: 5000,
    currency: "usd",
    paymentStatus,
    paymentIntentId: "pi_1",
    ...overrides,
  });

  it("marks a paid completed session paid", () => {
    expect(
      planTransition(
        "checkout.session.completed",
        "pending",
        session("paid"),
        order,
      ),
    ).toEqual({ kind: "paid" });
    // After the success page moved it to processing.
    expect(
      planTransition(
        "checkout.session.completed",
        "processing",
        session("paid"),
        order,
      ),
    ).toEqual({ kind: "paid" });
  });

  it("waits for async methods, then settles them", () => {
    expect(
      planTransition(
        "checkout.session.completed",
        "pending",
        session("unpaid"),
        order,
      ),
    ).toEqual({ kind: "processing" });
    expect(
      planTransition(
        "checkout.session.completed",
        "processing",
        session("unpaid"),
        order,
      ),
    ).toEqual({ kind: "none" });
    expect(
      planTransition(
        "checkout.session.async_payment_succeeded",
        "processing",
        session("paid"),
        order,
      ),
    ).toEqual({ kind: "paid" });
    expect(
      planTransition(
        "checkout.session.async_payment_failed",
        "processing",
        session("unpaid"),
        order,
      ),
    ).toEqual({ kind: "release", to: "failed" });
  });

  it("releases stock when a pending session expires", () => {
    expect(
      planTransition(
        "checkout.session.expired",
        "pending",
        session("unpaid"),
        order,
      ),
    ).toEqual({ kind: "release", to: "expired" });
  });

  it.each([
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ] as const)("never changes a paid order on %s", (event) => {
    expect(planTransition(event, "paid", session("paid"), order)).toEqual({
      kind: "none",
    });
    expect(
      planTransition(event, "needs_review", session("paid"), order),
    ).toEqual({ kind: "none" });
  });

  it("ignores endings for orders that already ended", () => {
    for (const status of ["cancelled", "expired", "failed"] as const) {
      expect(
        planTransition(
          "checkout.session.expired",
          status,
          session("unpaid"),
          order,
        ),
      ).toEqual({ kind: "none" });
      expect(
        planTransition(
          "checkout.session.async_payment_failed",
          status,
          session("unpaid"),
          order,
        ),
      ).toEqual({ kind: "none" });
    }
  });

  it("flags money arriving after stock was returned", () => {
    expect(
      planTransition(
        "checkout.session.completed",
        "cancelled",
        session("paid"),
        order,
      ),
    ).toMatchObject({ kind: "review" });
    expect(
      planTransition(
        "checkout.session.async_payment_succeeded",
        "expired",
        session("paid"),
        order,
      ),
    ).toMatchObject({ kind: "review" });
  });

  it("flags sessions that don't match the order or lack a PaymentIntent", () => {
    expect(
      planTransition(
        "checkout.session.completed",
        "pending",
        session("paid", { amountTotal: 1 }),
        order,
      ),
    ).toMatchObject({ kind: "review" });
    expect(
      planTransition(
        "checkout.session.completed",
        "pending",
        session("paid", { paymentIntentId: null }),
        order,
      ),
    ).toMatchObject({ kind: "review" });
  });
});
