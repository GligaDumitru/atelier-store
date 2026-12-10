import * as Sentry from "@sentry/nextjs";
import type { Instrumentation } from "next";
import {
  DATA_COLLECTION,
  reportingEnabled,
  scrubEvent,
} from "@/lib/monitoring";

/**
 * Server side Sentry (spec 0003). Loads only on the Node runtime (the proxy
 * runs on Node too) and only when reporting is on: a Vercel production or
 * preview deployment with a DSN. Errors only: no tracing, no logs, and none of
 * the personal data the SDK would collect by default.
 */
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  const environment = process.env.VERCEL_ENV;
  if (!reportingEnabled({ vercelEnv: environment, dsn })) return;

  Sentry.init({
    dsn,
    environment,
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    dataCollection: DATA_COLLECTION,
    beforeSend: scrubEvent,
    // The SDK default would add a stack to every log message; they all come
    // from log.ts, so Sentry would title them "<anonymous>" and group them.
    attachStacktrace: false,
    beforeBreadcrumb: (crumb) => (crumb.category === "console" ? null : crumb),
  });
}

/**
 * Every server error (render, route handler, server action, proxy). Tags the
 * digest the shopper sees as their reference code, so the two can be matched.
 * Without an initialised client this sends nothing.
 */
export const onRequestError: Instrumentation.onRequestError = (
  error,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const digest =
    typeof error === "object" && error !== null && "digest" in error
      ? String(error.digest)
      : undefined;

  Sentry.withScope((scope) => {
    if (digest) scope.setTag("digest", digest);
    scope.setTag("routeType", context.routeType);
    Sentry.captureRequestError(error, request, context);
  });
};
