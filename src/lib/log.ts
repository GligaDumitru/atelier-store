import "server-only";
import * as Sentry from "@sentry/nextjs";
import {
  describeError,
  pickFields,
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

function report(
  level: Exclude<Level, "info">,
  event: string,
  fields: LogFields,
  error: unknown,
) {
  Sentry.withScope((scope) => {
    scope.setTag("event", event);
    // One issue per event name: alerts and triage key on it, not on a stack.
    scope.setFingerprint([event]);
    scope.setExtras(fields);
    if (level === "error" && error !== undefined) {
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
) {
  try {
    const picked = pickFields(fields);
    const line: LogLine = { level, event, ...picked };
    if (error !== undefined) line.error = describeError(error);
    WRITERS[level](JSON.stringify(line));
    if (level !== "info") report(level, event, picked, error);
  } catch {
    // Never let logging break the caller.
  }
}

export const log = {
  info(event: string, fields?: Record<string, unknown>) {
    write("info", event, fields);
  },
  warn(event: string, fields?: Record<string, unknown>, error?: unknown) {
    write("warn", event, fields, error);
  },
  error(event: string, fields?: Record<string, unknown>, error?: unknown) {
    write("error", event, fields, error);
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
