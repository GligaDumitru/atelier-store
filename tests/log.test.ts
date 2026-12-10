// The server logger from spec 0003: one JSON line per call, allowlisted fields
// only, errors reduced by describeError, warn and error forwarded to Sentry,
// and never a throw (AC-10, AC-11).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "@/lib/log";

const sentry = vi.hoisted(() => {
  const scope = {
    setTag: vi.fn(),
    setExtras: vi.fn(),
    setFingerprint: vi.fn(),
  };
  return {
    scope,
    withScope: vi.fn((callback: (s: typeof scope) => void) => callback(scope)),
    captureException: vi.fn(),
    captureMessage: vi.fn(),
    flush: vi.fn<(ms: number) => Promise<boolean>>(async () => true),
  };
});

vi.mock("@sentry/nextjs", () => sentry);

const lines = {
  info: [] as string[],
  warn: [] as string[],
  error: [] as string[],
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const level of ["info", "warn", "error"] as const) {
    lines[level] = [];
    vi.spyOn(console, level).mockImplementation((line: string) => {
      lines[level].push(line);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const parse = (line: string | undefined) => JSON.parse(line ?? "null");

describe("log", () => {
  it("writes one JSON line with the level, event and allowlisted fields", () => {
    log.info("cart.updated", {
      orderId: "o1",
      count: 2,
      email: "shopper@example.com",
      session: { token: "secret" },
    });
    expect(lines.info).toHaveLength(1);
    expect(parse(lines.info[0])).toEqual({
      level: "info",
      event: "cart.updated",
      orderId: "o1",
      count: 2,
    });
  });

  it("never lets a field overwrite the level or the event", () => {
    log.info("checkout.started", { level: "error", event: "forged" });
    expect(parse(lines.info[0])).toEqual({
      level: "info",
      event: "checkout.started",
    });
  });

  it("does not send info lines to Sentry", () => {
    log.info("cart.updated", { orderId: "o1" });
    expect(sentry.withScope).not.toHaveBeenCalled();
  });

  it("reduces an error and keeps the raw object out of the line", () => {
    const error = Object.assign(new Error("connection reset"), {
      raw: { authorization: "Bearer secret" },
    });
    log.error("checkout.start_failed", { userId: "u1" }, error);
    const line = parse(lines.error[0]);
    expect(line).toMatchObject({
      level: "error",
      event: "checkout.start_failed",
      userId: "u1",
      error: { name: "Error", message: "connection reset" },
    });
    expect(lines.error[0]).not.toContain("Bearer");
  });

  it("reports an error as a Sentry exception tagged with its event", () => {
    const error = new Error("boom");
    log.error(
      "checkout.close_failed",
      { orderId: "o1", email: "x@y.z" },
      error,
    );
    expect(sentry.scope.setTag).toHaveBeenCalledWith(
      "event",
      "checkout.close_failed",
    );
    expect(sentry.scope.setExtras).toHaveBeenCalledWith({ orderId: "o1" });
    expect(sentry.captureException).toHaveBeenCalledWith(error);
    expect(sentry.captureMessage).not.toHaveBeenCalled();
  });

  it("reports an error with no thrown value as an error message", () => {
    log.error("order.needs_review", { orderId: "o1", reason: "mismatch" });
    expect(sentry.captureMessage).toHaveBeenCalledWith(
      "order.needs_review",
      "error",
    );
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it("reports a warning as a Sentry message", () => {
    log.warn("stripe_webhook.no_order_id", { eventId: "evt_1" });
    expect(parse(lines.warn[0])).toEqual({
      level: "warn",
      event: "stripe_webhook.no_order_id",
      eventId: "evt_1",
    });
    expect(sentry.captureMessage).toHaveBeenCalledWith(
      "stripe_webhook.no_order_id",
      "warning",
    );
  });

  it("groups a message by its event name alone", () => {
    log.warn("stripe_webhook.no_order_id", { eventId: "evt_1" });
    log.warn("stripe_webhook.order_not_found", { eventId: "evt_2" });
    log.error("order.needs_review", { orderId: "o1" });
    expect(sentry.scope.setFingerprint.mock.calls).toEqual([
      [["stripe_webhook.no_order_id"]],
      [["stripe_webhook.order_not_found"]],
      [["order.needs_review"]],
    ]);
  });

  it("keeps Sentry's own grouping for an exception, split by event name", () => {
    // Different bugs logged under one event name must stay separate issues.
    log.error("checkout.close_failed", {}, new Error("boom"));
    expect(sentry.scope.setFingerprint).toHaveBeenCalledWith([
      "{{ default }}",
      "checkout.close_failed",
    ]);
  });

  it("uses the caller's fingerprint after the event name when given", () => {
    log.error("order.needs_review", { orderId: "o1" }, undefined, {
      fingerprint: ["o1"],
    });
    log.error("stripe_webhook.failed", {}, new Error("boom"), {
      fingerprint: ["checkout.session.completed"],
    });
    expect(sentry.scope.setFingerprint.mock.calls).toEqual([
      [["order.needs_review", "o1"]],
      [["stripe_webhook.failed", "checkout.session.completed"]],
    ]);
  });

  it("never throws, even when writing or reporting fails", () => {
    vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("stdout closed");
    });
    sentry.withScope.mockImplementationOnce(() => {
      throw new Error("sentry down");
    });
    expect(() =>
      log.error("checkout.start_failed", {}, new Error("x")),
    ).not.toThrow();
    expect(() => log.warn("stripe_webhook.no_order_id")).not.toThrow();
  });

  it("flush waits for Sentry and never rejects", async () => {
    await log.flush(2000);
    expect(sentry.flush).toHaveBeenCalledWith(2000);
    sentry.flush.mockRejectedValueOnce(new Error("sentry down"));
    await expect(log.flush(2000)).resolves.toBeUndefined();
  });
});
