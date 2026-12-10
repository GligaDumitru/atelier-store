import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { resolveAppUrl } from "./src/lib/app-url";

// The browser's auth client reads NEXT_PUBLIC_APP_URL, which is inlined at
// build time. Previews leave it unset, so fill it in from the same rule the
// server uses (the preview's branch address). An explicitly set value is
// never touched, and nothing is added when no address applies.
const derivedAppUrl = process.env.NEXT_PUBLIC_APP_URL
  ? undefined
  : resolveAppUrl(process.env);

// The browser Sentry client needs the deployment's environment and release,
// which Vercel sets only for the build and the server (spec 0003).
const publicEnv: Record<string, string | undefined> = {
  NEXT_PUBLIC_APP_URL: derivedAppUrl,
  NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV,
  NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA,
};

const nextConfig: NextConfig = {
  env: Object.fromEntries(
    Object.entries(publicEnv).filter(
      (entry): entry is [string, string] => !!entry[1],
    ),
  ),
  cacheComponents: true,
  partialPrefetching: true,
  images: {
    remotePatterns: [{ protocol: "https", hostname: "images.unsplash.com" }],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Without SENTRY_AUTH_TOKEN the build still passes; source maps are just not
// uploaded. Client source maps are always deleted from the output, so they
// are never served publicly.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  release: { name: process.env.VERCEL_GIT_COMMIT_SHA },
  tunnelRoute: "/monitoring",
  widenClientFileUpload: true,
  sourcemaps: { delete: true },
  telemetry: false,
  silent: true,
});
