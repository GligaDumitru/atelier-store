import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "whsec_test_secret";
const mocks = vi.hoisted(() => ({ apply: vi.fn(), revalidateTag: vi.fn() }));

vi.mock("next/cache", () => ({ revalidateTag: mocks.revalidateTag }));
vi.mock("@/lib/checkout-webhook", () => ({ applyCheckoutEvent: mocks.apply }));

process.env.STRIPE_SECRET_KEY = "sk_test_unused";
const { POST } = await import("@/app/api/stripe/webhook/route");
const stripe = new Stripe("sk_test_unused");

const eventBody = (type: string, id = "evt_1") =>
  JSON.stringify({
    id,
    object: "event",
    type,
    data: { object: { id: "cs_test_1", object: "checkout.session" } },
  });

const signed = (payload: string, secret = SECRET) =>
  stripe.webhooks.generateTestHeaderString({ payload, secret });

const post = (payload: string, signature?: string) =>
  POST(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      body: payload,
      headers: signature ? { "stripe-signature": signature } : {},
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  mocks.apply.mockResolvedValue({ outcome: "paid", slugs: [] });
});

describe("POST /api/stripe/webhook", () => {
  it("rejects a request without a signature", async () => {
    expect((await post(eventBody("checkout.session.completed"))).status).toBe(
      400,
    );
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("rejects a signature made with another secret", async () => {
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body, "whsec_attacker"))).status).toBe(400);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("rejects a body changed after signing", async () => {
    const body = eventBody("checkout.session.completed");
    const tampered = body.replace("cs_test_1", "cs_test_2");
    expect((await post(tampered, signed(body))).status).toBe(400);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("acknowledges but ignores events the checkout flow doesn't use", async () => {
    const body = eventBody("payment_intent.succeeded");
    const response = await post(body, signed(body));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ignored: true });
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("applies a verified checkout event and invalidates restocked products", async () => {
    mocks.apply.mockResolvedValue({ outcome: "release", slugs: ["tote"] });
    const body = eventBody("checkout.session.expired");
    const response = await post(body, signed(body));
    expect(response.status).toBe(200);
    expect(mocks.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "evt_1",
        type: "checkout.session.expired",
      }),
    );
    expect(mocks.revalidateTag).toHaveBeenCalledWith("product:tote", {
      expire: 0,
    });
  });

  it("returns 500 so Stripe retries when applying fails", async () => {
    mocks.apply.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body))).status).toBe(500);
  });

  it("reports a missing API key as a config error, not a bad signature", async () => {
    vi.resetModules();
    const saved = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { POST: fresh } = await import("@/app/api/stripe/webhook/route");
      const body = eventBody("checkout.session.completed");
      const response = await fresh(
        new Request("http://localhost/api/stripe/webhook", {
          method: "POST",
          body,
          headers: { "stripe-signature": signed(body) },
        }),
      );
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "not configured" });
    } finally {
      process.env.STRIPE_SECRET_KEY = saved;
    }
  });

  it("refuses to run without a webhook secret", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body))).status).toBe(500);
    expect(mocks.apply).not.toHaveBeenCalled();
  });
});
