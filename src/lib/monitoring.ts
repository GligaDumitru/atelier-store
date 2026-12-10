import type { Breadcrumb, Event, init } from "@sentry/nextjs";

/**
 * Pure helpers for error monitoring (spec 0003). They decide whether reports
 * are sent at all, strip anything personal or secret from every Sentry event,
 * and keep log fields to a fixed allowlist. No imports with side effects, so
 * the browser, the server and the tests can all use them.
 */

/** Environments that report to Sentry. Local dev and tests never do. */
const REPORTING_ENVIRONMENTS = new Set(["production", "preview"]);

/**
 * Reporting is on only on a Vercel production or preview deployment with a
 * DSN. Pass `VERCEL_ENV` on the server and `NEXT_PUBLIC_VERCEL_ENV` in the
 * browser.
 */
export function reportingEnabled(env: {
  vercelEnv: string | undefined;
  dsn: string | undefined;
}): boolean {
  return (
    !!env.vercelEnv && REPORTING_ENVIRONMENTS.has(env.vercelEnv) && !!env.dsn
  );
}

type DataCollection = NonNullable<
  NonNullable<Parameters<typeof init>[0]>["dataCollection"]
>;

/**
 * What the SDK may collect on its own, for both the server and the browser.
 * The SDK's defaults collect user info, cookies, every header, query values,
 * request and response bodies and local variables; this store collects none
 * of them except a few harmless request headers. `scrubEvent` still runs on
 * every event as the backstop (spec 0003, AC-11).
 */
export const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { allow: ["user-agent", "accept-language", "content-type"] },
    response: false,
  },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
} satisfies DataCollection;

/** Next's control flow, thrown on purpose by `redirect()` and `notFound()`. */
const CONTROL_FLOW_DIGESTS = ["NEXT_REDIRECT", "NEXT_HTTP_ERROR_FALLBACK"];

export function isControlFlowDigest(digest: unknown): boolean {
  return (
    typeof digest === "string" &&
    CONTROL_FLOW_DIGESTS.some((prefix) => digest.startsWith(prefix))
  );
}

/**
 * Next's signal that a render pass it will throw away has finished: with
 * Cache Components, I/O still running when that pass ends (an uncached
 * `fetch`, such as a Neon HTTP query) rejects with this digest. React
 * normally swallows it; a library that catches it first sees an error.
 */
const ABORTED_RENDER_DIGEST = "HANGING_PROMISE_REJECTION";

/**
 * True when `error`, or anything it wraps through `cause` (Drizzle) or
 * `sourceError` (Neon's `NeonDbError`), is Next's aborted render signal.
 */
export function isAbortedRenderError(error: unknown, depth = 0): boolean {
  if (typeof error !== "object" || error === null || depth > 5) return false;
  const { digest, cause, sourceError } = error as {
    digest?: unknown;
    cause?: unknown;
    sourceError?: unknown;
  };
  return (
    digest === ABORTED_RENDER_DIGEST ||
    isAbortedRenderError(cause, depth + 1) ||
    isAbortedRenderError(sourceError, depth + 1)
  );
}

/** Headers that carry a secret, a session or the visitor's IP address. */
const DROPPED_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "stripe-signature",
  "forwarded",
  "x-forwarded-for",
  "x-real-ip",
  "x-vercel-forwarded-for",
  "x-vercel-proxied-for",
  "cf-connecting-ip",
  "true-client-ip",
]);

/** Headers that hold a whole URL, so their query values are redacted. */
const URL_HEADERS = new Set(["referer", "referrer"]);

const isDroppedHeader = (name: string) => {
  const lower = name.toLowerCase();
  return DROPPED_HEADERS.has(lower) || lower.startsWith("x-vercel-ip-");
};

export const REDACTED = "[redacted]";

/** Replace every value in a query string (with or without the `?`). */
export function redactQueryString(query: string): string {
  const leading = query.startsWith("?") ? "?" : "";
  const body = leading ? query.slice(1) : query;
  if (!body) return query;
  return (
    leading +
    body
      .split("&")
      .map((pair) => {
        if (!pair) return pair;
        const index = pair.indexOf("=");
        const key = index === -1 ? pair : pair.slice(0, index);
        return `${key}=${REDACTED}`;
      })
      .join("&")
  );
}

/** Redact every query value in a URL or path; the fragment is dropped. */
export function redactUrl(url: string): string {
  const withoutHash = url.split("#", 1)[0];
  const index = withoutHash.indexOf("?");
  if (index === -1) return withoutHash;
  return (
    withoutHash.slice(0, index) + redactQueryString(withoutHash.slice(index))
  );
}

function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  if (crumb.category === "console") return null;
  if (!crumb.data) return crumb;
  const data = { ...crumb.data };
  for (const key of ["url", "from", "to"]) {
    if (typeof data[key] === "string") data[key] = redactUrl(data[key]);
  }
  return { ...crumb, data };
}

/**
 * Drizzle's `DrizzleQueryError` message is `Failed query: <sql>\nparams:
 * <values>`, and the values can be an email or an address. The SQL is
 * parameterised, so it is kept; everything from `params:` on is replaced.
 */
const QUERY_PARAMS = /(^|\n)params:[\s\S]*$/;

export function redactErrorMessage(message: string): string {
  return message.replace(QUERY_PARAMS, `$1params: ${REDACTED}`);
}

/**
 * Applied to every server and browser event before it is sent (`beforeSend`).
 * Returns `null` to drop the event. See the `scrubEvent` table in spec 0003.
 */
export function scrubEvent<T extends Event>(event: T): T | null {
  if (isControlFlowDigest(event.tags?.digest)) return null;

  const scrubbed: T = { ...event };
  delete scrubbed.server_name;

  if (scrubbed.user) {
    const { id } = scrubbed.user;
    if (id === undefined) delete scrubbed.user;
    else scrubbed.user = { id };
  }

  if (scrubbed.request) {
    const request = { ...scrubbed.request };
    delete request.cookies;
    delete request.data;
    delete request.env;
    if (request.headers) {
      request.headers = Object.fromEntries(
        Object.entries(request.headers)
          .filter(([name]) => !isDroppedHeader(name))
          .map(([name, value]) =>
            URL_HEADERS.has(name.toLowerCase())
              ? [name, redactUrl(value)]
              : [name, value],
          ),
      );
    }
    if (typeof request.url === "string") request.url = redactUrl(request.url);
    if (typeof request.query_string === "string") {
      request.query_string = redactQueryString(request.query_string);
    } else if (request.query_string !== undefined) {
      request.query_string = REDACTED;
    }
    scrubbed.request = request;
  }

  const nextContext = scrubbed.contexts?.nextjs;
  if (nextContext && typeof nextContext.request_path === "string") {
    scrubbed.contexts = {
      ...scrubbed.contexts,
      nextjs: {
        ...nextContext,
        request_path: redactUrl(nextContext.request_path),
      },
    };
  }

  if (scrubbed.breadcrumbs) {
    scrubbed.breadcrumbs = scrubbed.breadcrumbs
      .map(scrubBreadcrumb)
      .filter((crumb): crumb is Breadcrumb => crumb !== null);
  }

  if (scrubbed.exception?.values) {
    scrubbed.exception = {
      ...scrubbed.exception,
      values: scrubbed.exception.values.map((value) =>
        typeof value.value === "string"
          ? { ...value, value: redactErrorMessage(value.value) }
          : value,
      ),
    };
  }

  // Extras carry log fields only (PR B), so they pass the same allowlist.
  if (scrubbed.extra) scrubbed.extra = pickFields(scrubbed.extra);

  return scrubbed;
}

/**
 * The only keys a log line or a report may carry. Adding one is a code change
 * with a test (spec 0003, Key invariants).
 */
export const ALLOWED_FIELDS = [
  "orderId",
  "userId",
  "eventId",
  "eventType",
  "sessionId",
  "paymentIntentId",
  "productId",
  "slug",
  "reason",
  "status",
  "outcome",
  "path",
  "digest",
  "count",
] as const;

export type LogFieldName = (typeof ALLOWED_FIELDS)[number];
export type LogFieldValue = string | number | boolean | null;
export type LogFields = Partial<Record<LogFieldName, LogFieldValue>>;

const ALLOWED = new Set<string>(ALLOWED_FIELDS);

/**
 * Keep allowlisted keys with plain values only. Anything else, including a
 * nested object on an allowed key, is dropped.
 */
export function pickFields(fields: Record<string, unknown> = {}): LogFields {
  const picked: Record<string, LogFieldValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED.has(key)) continue;
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      picked[key] = value;
    }
  }
  return picked as LogFields;
}

export type ErrorSummary = {
  name: string;
  message: string;
  stack?: string;
  type?: string;
  code?: string;
  requestId?: string;
};

const stringProp = (value: object, key: string): string | undefined => {
  const prop = (value as Record<string, unknown>)[key];
  return typeof prop === "string" ? prop : undefined;
};

/**
 * Reduce a thrown value to its name, message and stack, plus a Stripe error's
 * type, code and request id. Never the raw object, which may hold a whole
 * Stripe session or request. A failed query's params are redacted from the
 * message and from the stack's first line.
 */
export function describeError(error: unknown): ErrorSummary {
  if (!(error instanceof Error)) {
    return { name: "NonError", message: String(error) };
  }
  const message = redactErrorMessage(error.message);
  const summary: ErrorSummary = { name: error.name, message };
  if (error.stack) {
    // The stack's first lines repeat the message: keep only the frames and
    // put the redacted message in front of them.
    const frames = error.stack.indexOf("\n    at ");
    if (frames !== -1) {
      summary.stack = `${error.name}: ${message}${error.stack.slice(frames)}`;
    }
  }
  const type = stringProp(error, "type");
  if (type?.startsWith("Stripe")) {
    summary.type = type;
    const code = stringProp(error, "code");
    const requestId = stringProp(error, "requestId");
    if (code) summary.code = code;
    if (requestId) summary.requestId = requestId;
  }
  return summary;
}
