// Pure monitoring helpers from spec 0003: the reporting gate (AC-6), the
// scrubber every Sentry event passes through (AC-11, AC-12), and the log field
// allowlist and error summary the logger builds on (AC-10, AC-11).

import type { ErrorEvent } from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import {
  DATA_COLLECTION,
  describeError,
  isAbortedRenderError,
  pickFields,
  redactErrorMessage,
  redactUrl,
  reportingEnabled,
  scrubEvent,
} from "@/lib/monitoring";

const DSN = "https://public@o0.ingest.sentry.io/0";

describe("reportingEnabled", () => {
  it.each(["production", "preview"])("is on for %s with a DSN", (vercelEnv) => {
    expect(reportingEnabled({ vercelEnv, dsn: DSN })).toBe(true);
  });

  it.each([
    ["no VERCEL_ENV", undefined, DSN],
    ["development", "development", DSN],
    ["an unknown environment", "staging", DSN],
    ["a missing DSN", "production", undefined],
    ["an empty DSN", "preview", ""],
  ])("is off for %s", (_label, vercelEnv, dsn) => {
    expect(reportingEnabled({ vercelEnv, dsn })).toBe(false);
  });
});

describe("redactUrl", () => {
  it("redacts every query value and drops the fragment", () => {
    expect(
      redactUrl("https://shop.test/checkout/complete?session_id=cs_1&x#top"),
    ).toBe(
      "https://shop.test/checkout/complete?session_id=[redacted]&x=[redacted]",
    );
  });

  it("leaves a URL without a query alone", () => {
    expect(redactUrl("/products/bag")).toBe("/products/bag");
  });
});

const queryError = new DrizzleQueryError(
  'select "id" from "user" where "email" = $1 and "city" = $2',
  ["shopper@example.com", "Berlin"],
  new Error("connection reset"),
);

const fullEvent = (): ErrorEvent => ({
  type: undefined,
  event_id: "abc",
  server_name: "lambda-host",
  user: {
    id: "user_1",
    email: "shopper@example.com",
    username: "Shopper",
    ip_address: "203.0.113.9",
  },
  request: {
    url: "https://shop.test/sign-in?token=abc&next=%2Faccount",
    query_string: "token=abc&next=%2Faccount",
    method: "POST",
    cookies: { "better-auth.session_token": "secret" },
    data: { password: "hunter2" },
    headers: {
      Authorization: "Bearer secret",
      cookie: "better-auth.session_token=secret",
      "stripe-signature": "t=1,v1=deadbeef",
      "x-forwarded-for": "203.0.113.9",
      "x-vercel-ip-city": "Berlin",
      "user-agent": "Mozilla/5.0",
      Referer: "https://shop.test/search?q=private%20text#top",
    },
    env: { REMOTE_ADDR: "203.0.113.9" },
  },
  exception: {
    values: [
      { type: "DrizzleQueryError", value: queryError.message },
      { type: "Error", value: "connection reset" },
    ],
  },
  extra: { orderId: "ord_1", email: "shopper@example.com", raw: { a: 1 } },
  contexts: {
    nextjs: { request_path: "/checkout/complete?session_id=cs_1" },
  },
  breadcrumbs: [
    { category: "console", message: "shopper@example.com" },
    { category: "fetch", data: { url: "/api/thing?email=a%40b.c" } },
    { category: "navigation", data: { from: "/a?x=1", to: "/b?y=2" } },
  ],
});

describe("scrubEvent", () => {
  const scrubbed = scrubEvent(fullEvent())!;

  it("keeps only the user id", () => {
    expect(scrubbed.user).toEqual({ id: "user_1" });
  });

  it("removes the user entirely when it has no id", () => {
    const event = fullEvent();
    event.user = { ip_address: "203.0.113.9" };
    expect(scrubEvent(event)!.user).toBeUndefined();
  });

  it("removes the server name, cookies, request body and request env", () => {
    expect(scrubbed.server_name).toBeUndefined();
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(scrubbed.request?.env).toBeUndefined();
  });

  it("redacts a failed query's params but keeps its SQL", () => {
    expect(scrubbed.exception?.values).toEqual([
      {
        type: "DrizzleQueryError",
        value:
          'Failed query: select "id" from "user" where "email" = $1 and "city" = $2\nparams: [redacted]',
      },
      { type: "Error", value: "connection reset" },
    ]);
  });

  it("keeps only allowlisted plain extras", () => {
    expect(scrubbed.extra).toEqual({ orderId: "ord_1" });
  });

  it("removes auth, cookie, signature and IP headers", () => {
    expect(scrubbed.request?.headers).toMatchObject({
      "user-agent": "Mozilla/5.0",
    });
    expect(Object.keys(scrubbed.request?.headers ?? {})).toEqual([
      "user-agent",
      "Referer",
    ]);
  });

  it("redacts query values in the Referer header", () => {
    expect(scrubbed.request?.headers?.Referer).toBe(
      "https://shop.test/search?q=[redacted]",
    );
  });

  it("redacts every query value", () => {
    expect(scrubbed.request?.url).toBe(
      "https://shop.test/sign-in?token=[redacted]&next=[redacted]",
    );
    expect(scrubbed.request?.query_string).toBe(
      "token=[redacted]&next=[redacted]",
    );
    expect(scrubbed.contexts?.nextjs?.request_path).toBe(
      "/checkout/complete?session_id=[redacted]",
    );
  });

  it("drops console breadcrumbs and redacts breadcrumb URLs", () => {
    expect(scrubbed.breadcrumbs).toEqual([
      { category: "fetch", data: { url: "/api/thing?email=[redacted]" } },
      {
        category: "navigation",
        data: { from: "/a?x=[redacted]", to: "/b?y=[redacted]" },
      },
    ]);
  });

  it("leaves no personal or secret value anywhere in the event", () => {
    const text = JSON.stringify(scrubbed);
    for (const value of [
      "shopper@example.com",
      "203.0.113.9",
      "hunter2",
      "secret",
      "deadbeef",
      "abc&",
      "cs_1",
      "Berlin",
      "private",
    ]) {
      expect(text).not.toContain(value);
    }
  });

  it("does not change the event it was given", () => {
    const event = fullEvent();
    scrubEvent(event);
    expect(event).toEqual(fullEvent());
  });

  it.each([
    "NEXT_REDIRECT;replace;/sign-in;307;",
    "NEXT_HTTP_ERROR_FALLBACK;404",
  ])("drops Next control flow (%s)", (digest) => {
    expect(scrubEvent({ type: undefined, tags: { digest } })).toBeNull();
  });

  it("keeps a real error's digest", () => {
    const event = scrubEvent({ type: undefined, tags: { digest: "2817394" } });
    expect(event?.tags).toEqual({ digest: "2817394" });
  });
});

// Next's thrown away render pass rejects pending I/O with this digest; the
// auth logger must recognise it however deeply Drizzle and Neon wrap it
// (AC-10: no noise lines for a non failure).
describe("isAbortedRenderError", () => {
  const signal = () =>
    Object.assign(new Error("prerender complete"), {
      digest: "HANGING_PROMISE_REJECTION",
    });

  it("recognises the signal itself", () => {
    expect(isAbortedRenderError(signal())).toBe(true);
  });

  it("finds the signal through a Drizzle `cause`", () => {
    expect(
      isAbortedRenderError(new Error("Failed query", { cause: signal() })),
    ).toBe(true);
  });

  it("finds the signal through Neon's `sourceError` inside a Drizzle `cause`", () => {
    const neon = Object.assign(new Error("Error connecting to database"), {
      sourceError: signal(),
    });
    expect(
      isAbortedRenderError(new Error("Failed query", { cause: neon })),
    ).toBe(true);
  });

  it("is false for an ordinary error chain", () => {
    const neon = Object.assign(new Error("Error connecting to database"), {
      sourceError: new Error("connection refused"),
    });
    expect(
      isAbortedRenderError(new Error("Failed query", { cause: neon })),
    ).toBe(false);
  });

  it("is false for other Next digests, such as a redirect or not found", () => {
    expect(
      isAbortedRenderError({ digest: "NEXT_REDIRECT;replace;/;307;" }),
    ).toBe(false);
    expect(
      isAbortedRenderError({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    ).toBe(false);
  });

  it("is false for values that are not objects", () => {
    expect(isAbortedRenderError(undefined)).toBe(false);
    expect(isAbortedRenderError(null)).toBe(false);
    expect(isAbortedRenderError("HANGING_PROMISE_REJECTION")).toBe(false);
  });

  it("stops on a cause chain that loops back on itself", () => {
    const loop: { cause?: unknown } = {};
    loop.cause = loop;
    expect(isAbortedRenderError(loop)).toBe(false);
  });
});

describe("redactErrorMessage", () => {
  it("leaves a message without params alone", () => {
    expect(redactErrorMessage("Sold out")).toBe("Sold out");
  });

  it("redacts params that span several lines", () => {
    expect(redactErrorMessage("Failed query: x\nparams: a,\nb")).toBe(
      "Failed query: x\nparams: [redacted]",
    );
  });
});

describe("pickFields", () => {
  it("keeps allowlisted keys with plain values", () => {
    expect(
      pickFields({ orderId: "o1", userId: "u1", count: 2, outcome: null }),
    ).toEqual({ orderId: "o1", userId: "u1", count: 2, outcome: null });
  });

  it("drops personal data and whole objects", () => {
    expect(
      pickFields({
        orderId: "o1",
        email: "shopper@example.com",
        address: { line1: "1 Street" },
        session: { id: "cs_1" },
        reason: { nested: true },
        count: Number.NaN,
      }),
    ).toEqual({ orderId: "o1" });
  });
});

describe("describeError", () => {
  it("reduces an error to its name, message and stack", () => {
    const error = new TypeError("boom");
    const summary = describeError(Object.assign(error, { raw: { secret: 1 } }));
    expect(summary).toEqual({
      name: "TypeError",
      message: "boom",
      stack: error.stack,
    });
  });

  it("adds a Stripe error's type, code and request id only", () => {
    const error = Object.assign(new Error("No such session"), {
      type: "StripeInvalidRequestError",
      code: "resource_missing",
      requestId: "req_123",
      raw: { headers: { authorization: "Bearer sk" } },
    });
    const summary = describeError(error);
    expect(summary).toMatchObject({
      type: "StripeInvalidRequestError",
      code: "resource_missing",
      requestId: "req_123",
    });
    expect(JSON.stringify(summary)).not.toContain("Bearer");
  });

  it("redacts a failed query's params from the message and the stack", () => {
    const summary = describeError(queryError);
    expect(summary.message).toBe(
      'Failed query: select "id" from "user" where "email" = $1 and "city" = $2\nparams: [redacted]',
    );
    expect(summary.stack).toMatch(
      /^Error: Failed query: .*\nparams: \[redacted\]\n {4}at /,
    );
    const text = JSON.stringify(summary);
    expect(text).not.toContain("shopper@example.com");
    expect(text).not.toContain("Berlin");
  });

  it("describes a thrown non error", () => {
    expect(describeError("nope")).toEqual({
      name: "NonError",
      message: "nope",
    });
  });
});

describe("DATA_COLLECTION", () => {
  it("turns off everything personal the SDK collects by default", () => {
    expect(DATA_COLLECTION).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
      httpHeaders: { response: false },
    });
  });

  it("allows only harmless request headers", () => {
    const allowed = DATA_COLLECTION.httpHeaders.request.allow;
    for (const header of ["authorization", "cookie", "stripe-signature"]) {
      expect(allowed).not.toContain(header);
    }
    expect(allowed.some((header) => header.includes("forwarded"))).toBe(false);
  });
});
