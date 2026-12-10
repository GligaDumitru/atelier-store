import * as Sentry from "@sentry/nextjs";
import {
  DATA_COLLECTION,
  reportingEnabled,
  scrubEvent,
} from "@/lib/monitoring";

/**
 * Browser side Sentry (spec 0003): uncaught errors only, sent through the same
 * origin tunnel `/monitoring`. No session replay, no performance tracing, no
 * release health sessions, and none of the personal data the SDK would
 * collect by default. The environment and release are inlined at build time
 * by next.config.ts.
 */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
const environment = process.env.NEXT_PUBLIC_VERCEL_ENV;

if (reportingEnabled({ vercelEnv: environment, dsn })) {
  Sentry.init({
    dsn,
    environment,
    release: process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA,
    dataCollection: DATA_COLLECTION,
    // The Next.js SDK adds browser tracing and release health sessions by
    // default; this store reports errors only (spec 0003, AC-5).
    integrations: (defaults) =>
      defaults.filter(
        (integration) =>
          integration.name !== "BrowserTracing" &&
          integration.name !== "BrowserSession",
      ),
    beforeSend: scrubEvent,
    beforeBreadcrumb: (crumb) => (crumb.category === "console" ? null : crumb),
  });
}
