import "server-only";
import * as Sentry from "@sentry/nextjs";
import {
  describeError,
  isAbortedRenderError,
  pickFields,
  redactErrorMessage,
  type ErrorSummary,
  type LogFields,
} from "@/lib/monitoring";

/**
 * The only way server code logs or reports (spec 0003, AC-10, AC-11).
 *
 * Each call writes one JSON line `{ level, event, ...fields, error? }`.
 * Fields outside the allowlist in `monitoring.ts` are dropped, and an error is
 * reduced to its name, message and stack (plus a Stripe error's type, code and
 * request id). `warn` also sends a Sentry message and `error` a Sentry
 * exception, tagged `event` with the fields as extras. With reporting off
 * (local dev, tests) Sentry sends nothing.
 *
 * The logger never throws: a logging or Sentry fault can't fail a request.
 * Code that logs an error returns a result; code that rethrows doesn't log.
 */

type Level = "info" | "warn" | "error";

/**
 * How Sentry groups a report. By default a message is one issue per event
 * name, and an exception keeps Sentry's own grouping (by stack) split by event
 * name, so different bugs logged under one name stay separate issues. Pass
 * `fingerprint` to group by the event name plus these values instead, as the
 * spec does for alerting events (one `order.needs_review` issue per order).
 */
export type ReportOptions = { fingerprint?: string[] };

type LogLine = {
  level: Level;
  event: string;
  error?: ErrorSummary;
} & LogFields;

const WRITERS = {
  info: (line: string) => console.info(line),
  warn: (line: string) => console.warn(line),
  error: (line: string) => console.error(line),
} satisfies Record<Level, (line: string) => void>;

function fingerprintOf(
  event: string,
  isException: boolean,
  options: ReportOptions | undefined,
): string[] {
  if (options?.fingerprint) return [event, ...options.fingerprint];
  if (isException) return ["{{ default }}", event];
  return [event];
}

function report(
  level: Exclude<Level, "info">,
  event: string,
  fields: LogFields,
  error: unknown,
  options: ReportOptions | undefined,
) {
  const isException = level === "error" && error !== undefined;
  Sentry.withScope((scope) => {
    scope.setTag("event", event);
    scope.setFingerprint(fingerprintOf(event, isException, options));
    scope.setExtras(fields);
    if (isException) {
      Sentry.captureException(error);
    } else {
      Sentry.captureMessage(event, level === "warn" ? "warning" : "error");
    }
  });
}

function write(
  level: Level,
  event: string,
  fields?: Record<string, unknown>,
  error?: unknown,
  options?: ReportOptions,
) {
  try {
    const picked = pickFields(fields);
    const line: LogLine = { level, event, ...picked };
    if (error !== undefined) line.error = describeError(error);
    WRITERS[level](JSON.stringify(line));
    if (level !== "info") report(level, event, picked, error, options);
  } catch {
    // Never let logging break the caller.
  }
}

export const log = {
  info(event: string, fields?: Record<string, unknown>) {
    write("info", event, fields);
  },
  warn(
    event: string,
    fields?: Record<string, unknown>,
    error?: unknown,
    options?: ReportOptions,
  ) {
    write("warn", event, fields, error, options);
  },
  error(
    event: string,
    fields?: Record<string, unknown>,
    error?: unknown,
    options?: ReportOptions,
  ) {
    write("error", event, fields, error, options);
  },
  /**
   * Wait (at most `ms`) for queued reports to be sent, before a serverless
   * function returns on a money path. Never rejects.
   */
  async flush(ms: number): Promise<void> {
    try {
      await Sentry.flush(ms);
    } catch {
      // A Sentry outage must not fail the request.
    }
  },
};

/**
 * Better Auth's `logger.log` option. Its default logger prints whole error
 * objects, and a failed session query's Drizzle error lists the query params,
 * which include the session token. Here its messages go through `log`
 * instead: the message becomes `reason`, other arguments are dropped, and an
 * error is reduced (params redacted). Next's aborted render signal is not a
 * failure (that pass is thrown away), so it is not logged at all.
 */
export function logAuthMessage(
  level: "debug" | "info" | "warn" | "error",
  message: string,
  ...args: unknown[]
): void {
  try {
    const error = args.find((arg) => arg instanceof Error);
    if (error !== undefined && isAbortedRenderError(error)) return;
    const fields = { reason: redactErrorMessage(String(message)) };
    if (level === "error") write("error", "auth.error", fields, error);
    else if (level === "warn") write("warn", "auth.warning", fields, error);
    else write("info", "auth.info", fields);
  } catch {
    // Never let logging break the caller.
  }
}
