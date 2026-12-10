// The server logger from spec 0003: one JSON line per call, allowlisted fields
// only, errors reduced by describeError, warn and error forwarded to Sentry,
// and never a throw (AC-10, AC-11).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log, logAuthMessage } from "@/lib/log";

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

// Better Auth's own messages (its `logger.log` option). A session lookup cut
// off by Next's thrown away render pass used to print the whole Drizzle error,
// session token included, on every signed in page view.
describe("logAuthMessage", () => {
  const TOKEN = "PsSwCWTdN6ndOCCd3fL0o8slP5Ev6nJF";

  // The chain seen in production: Drizzle's query error wraps Neon's error,
  // which carries Next's aborted render signal as `sourceError`.
  const sessionQueryError = (sourceError: unknown) => {
    const neon = Object.assign(new Error("Error connecting to database"), {
      name: "NeonDbError",
      sourceError,
    });
    return new Error(
      `Failed query: select "id", "token" from "session" where "session"."token" = $1\nparams: ${TOKEN}`,
      { cause: neon },
    );
  };
  const abortedRender = Object.assign(
    new Error(
      "During prerendering, fetch() rejects when the prerender is complete.",
    ),
    { digest: "HANGING_PROMISE_REJECTION" },
  );

  it("drops Next's aborted render signal, wherever it sits in the chain", () => {
    logAuthMessage(
      "error",
      "INTERNAL_SERVER_ERROR",
      sessionQueryError(abortedRender),
    );
    logAuthMessage("error", "INTERNAL_SERVER_ERROR", abortedRender);
    expect(lines.error).toEqual([]);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it("logs any other error as auth.error with the params redacted", () => {
    logAuthMessage(
      "error",
      "INTERNAL_SERVER_ERROR",
      sessionQueryError(new Error("connection refused")),
    );
    expect(lines.error).toHaveLength(1);
    expect(lines.error[0]).not.toContain(TOKEN);
    const line = parse(lines.error[0]);
    expect(line).toMatchObject({
      level: "error",
      event: "auth.error",
      reason: "INTERNAL_SERVER_ERROR",
    });
    expect(line.error.message).toContain("params: [redacted]");
    expect(sentry.scope.setTag).toHaveBeenCalledWith("event", "auth.error");
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it("keeps only the message of a warning, never its other arguments", () => {
    logAuthMessage("warn", "secret should be at least 32 characters", {
      token: TOKEN,
    });
    expect(lines.warn).toHaveLength(1);
    expect(parse(lines.warn[0])).toEqual({
      level: "warn",
      event: "auth.warning",
      reason: "secret should be at least 32 characters",
    });
  });

  it("redacts query params even when they are in the message itself", () => {
    logAuthMessage("error", `Failed query: select 1\nparams: ${TOKEN}`);
    expect(lines.error[0]).not.toContain(TOKEN);
  });

  it("drops the aborted render signal at warn level too", () => {
    logAuthMessage("warn", "session lookup failed", abortedRender);
    expect(lines.warn).toEqual([]);
    expect(sentry.withScope).not.toHaveBeenCalled();
  });

  it("reduces an error attached to a warning, params redacted", () => {
    logAuthMessage(
      "warn",
      "session lookup failed",
      sessionQueryError(new Error("timeout")),
    );
    expect(lines.warn).toHaveLength(1);
    expect(lines.warn[0]).not.toContain(TOKEN);
    const line = parse(lines.warn[0]);
    expect(line).toMatchObject({
      level: "warn",
      event: "auth.warning",
      reason: "session lookup failed",
    });
    expect(line.error.message).toContain("params: [redacted]");
  });

  it("finds the error among other arguments and drops the rest", () => {
    logAuthMessage(
      "error",
      "INTERNAL_SERVER_ERROR",
      { token: TOKEN },
      `cookie=${TOKEN}`,
      new Error("boom"),
    );
    expect(lines.error).toHaveLength(1);
    expect(lines.error[0]).not.toContain(TOKEN);
    expect(parse(lines.error[0]).error.message).toBe("boom");
  });

  it("reports an error message with no Error attached as a Sentry message", () => {
    logAuthMessage("error", "INTERNAL_SERVER_ERROR");
    expect(parse(lines.error[0])).toEqual({
      level: "error",
      event: "auth.error",
      reason: "INTERNAL_SERVER_ERROR",
    });
    expect(sentry.captureMessage).toHaveBeenCalledWith("auth.error", "error");
    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it("never throws, even when the message cannot be turned into a string", () => {
    const hostile = {
      toString() {
        throw new Error("no");
      },
    } as unknown as string;
    expect(() => logAuthMessage("error", hostile)).not.toThrow();
  });

  it("writes info and debug as info lines, not sent to Sentry", () => {
    logAuthMessage("info", "migrated");
    logAuthMessage("debug", "detail");
    expect(lines.info.map(parse).map((l) => l.event)).toEqual([
      "auth.info",
      "auth.info",
    ]);
    expect(sentry.withScope).not.toHaveBeenCalled();
  });
});
