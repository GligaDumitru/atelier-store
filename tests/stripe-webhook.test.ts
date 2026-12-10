import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "whsec_test_secret";
const mocks = vi.hoisted(() => ({
  apply: vi.fn(),
  revalidateTag: vi.fn(),
  log: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flush: vi.fn(async () => {}),
  },
}));

vi.mock("next/cache", () => ({ revalidateTag: mocks.revalidateTag }));
vi.mock("@/lib/checkout-webhook", () => ({ applyCheckoutEvent: mocks.apply }));
vi.mock("@/lib/log", () => ({ log: mocks.log }));

const ORDER_ID = "6d5f9f6e-7994-48d3-bfa8-c74cbf346681";

process.env.STRIPE_SECRET_KEY = "sk_test_unused";
const { POST } = await import("@/app/api/stripe/webhook/route");
const stripe = new Stripe("sk_test_unused");

const eventBody = (type: string, id = "evt_1", metadata?: object) =>
  JSON.stringify({
    id,
    object: "event",
    type,
    data: { object: { id: "cs_test_1", object: "checkout.session", metadata } },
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
  it("rejects a request without a signature, with a warning", async () => {
    expect((await post(eventBody("checkout.session.completed"))).status).toBe(
      400,
    );
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.log.warn).toHaveBeenCalledExactlyOnceWith(
      "stripe_webhook.bad_signature",
      { reason: "missing" },
    );
    expect(mocks.log.error).not.toHaveBeenCalled();
    expect(mocks.log.flush).toHaveBeenCalledWith(2000);
  });

  it("rejects a signature made with another secret, with a warning", async () => {
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body, "whsec_attacker"))).status).toBe(400);
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.log.warn).toHaveBeenCalledExactlyOnceWith(
      "stripe_webhook.bad_signature",
      { reason: "invalid" },
    );
    expect(mocks.log.error).not.toHaveBeenCalled();
    expect(mocks.log.flush).toHaveBeenCalledWith(2000);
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

  it("returns 500 so Stripe retries when applying fails, and reports it", async () => {
    const failure = new Error("db down");
    mocks.apply.mockRejectedValue(failure);
    const body = eventBody("checkout.session.completed", "evt_9", {
      order_id: ORDER_ID,
    });
    expect((await post(body, signed(body))).status).toBe(500);
    expect(mocks.log.error).toHaveBeenCalledExactlyOnceWith(
      "stripe_webhook.failed",
      {
        reason: "apply_failed",
        eventId: "evt_9",
        eventType: "checkout.session.completed",
        orderId: ORDER_ID,
      },
      failure,
      { fingerprint: ["checkout.session.completed"] },
    );
    expect(mocks.log.flush).toHaveBeenCalledWith(2000);
  });

  it("leaves the order id out when the event carries none", async () => {
    mocks.apply.mockRejectedValue(new Error("db down"));
    const body = eventBody("checkout.session.expired", "evt_10", {
      order_id: "not-an-order-id",
    });
    expect((await post(body, signed(body))).status).toBe(500);
    expect(mocks.log.error.mock.calls[0]?.[1]).toEqual({
      reason: "apply_failed",
      eventId: "evt_10",
      eventType: "checkout.session.expired",
      orderId: undefined,
    });
  });

  it("reports an order flagged for review after the event is applied", async () => {
    mocks.apply.mockResolvedValue({
      outcome: "review",
      orderId: ORDER_ID,
      slugs: [],
      review: {
        reason: "session does not match order",
        userId: "user_1",
        sessionId: "cs_test_1",
      },
    });
    const body = eventBody("checkout.session.completed", "evt_11");
    const response = await post(body, signed(body));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      received: true,
      outcome: "review",
    });
    expect(mocks.log.error).toHaveBeenCalledExactlyOnceWith(
      "order.needs_review",
      {
        orderId: ORDER_ID,
        reason: "session does not match order",
        userId: "user_1",
        eventId: "evt_11",
        sessionId: "cs_test_1",
        path: "webhook",
      },
      undefined,
      { fingerprint: [ORDER_ID] },
    );
    // Reported only once applyCheckoutEvent (and its transaction) finished.
    expect(mocks.apply.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.log.error.mock.invocationCallOrder[0]!,
    );
    expect(mocks.log.flush).toHaveBeenCalledWith(2000);
  });

  it("reports nothing for an applied event that needs no person", async () => {
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body))).status).toBe(200);
    expect(mocks.log.error).not.toHaveBeenCalled();
    expect(mocks.log.warn).not.toHaveBeenCalled();
  });

  it.each([
    [{ event: "stripe_webhook.no_order_id" }, "unknown-order"],
    [
      { event: "stripe_webhook.order_not_found", orderId: ORDER_ID },
      "unknown-order",
    ],
    [{ event: "stripe_webhook.missing_shipping", orderId: ORDER_ID }, "paid"],
  ] as const)(
    "logs %o after the event is applied, and flushes before replying",
    async (warning, outcome) => {
      mocks.apply.mockResolvedValue({ outcome, slugs: [], warning });
      const body = eventBody("checkout.session.completed", "evt_w");
      const response = await post(body, signed(body));
      expect(response.status).toBe(200);
      const { event, ...fields } = warning;
      expect(mocks.log.warn).toHaveBeenCalledExactlyOnceWith(event, {
        eventId: "evt_w",
        eventType: "checkout.session.completed",
        ...fields,
      });
      expect(mocks.log.error).not.toHaveBeenCalled();
      // Logged only once applyCheckoutEvent (and its transaction) finished,
      // and sent before the reply.
      expect(mocks.apply.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.log.warn.mock.invocationCallOrder[0]!,
      );
      expect(mocks.log.flush).toHaveBeenCalledWith(2000);
    },
  );

  it("doesn't wait on a flush when there is nothing to report", async () => {
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body))).status).toBe(200);
    expect(mocks.log.flush).not.toHaveBeenCalled();
  });

  it("still answers 200 for a stored review when reporting fails to flush", async () => {
    mocks.apply.mockResolvedValue({
      outcome: "review",
      orderId: ORDER_ID,
      slugs: [],
      review: { reason: "r", userId: "u", sessionId: "cs_test_1" },
    });
    // log.flush never rejects by contract; a slow Sentry only delays the reply.
    mocks.log.flush.mockImplementationOnce(
      () => new Promise<void>((resolve) => setTimeout(resolve, 5)),
    );
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body))).status).toBe(200);
  });

  it("reports a missing API key as a config error, not a bad signature", async () => {
    vi.resetModules();
    const saved = process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_SECRET_KEY;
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
      expect(mocks.log.error).toHaveBeenCalledWith(
        "stripe_webhook.failed",
        { reason: "client_unavailable" },
        expect.any(Error),
        { fingerprint: ["unverified"] },
      );
    } finally {
      process.env.STRIPE_SECRET_KEY = saved;
    }
  });

  it("refuses to run without a webhook secret", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const body = eventBody("checkout.session.completed");
    expect((await post(body, signed(body))).status).toBe(500);
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.log.error).toHaveBeenCalledExactlyOnceWith(
      "stripe_webhook.failed",
      { reason: "secret_missing" },
      undefined,
      { fingerprint: ["unverified"] },
    );
    expect(mocks.log.flush).toHaveBeenCalledWith(2000);
  });
});
