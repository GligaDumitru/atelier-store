import type { NextConfig } from "next";
import { resolveAppUrl } from "./src/lib/app-url";

// The browser's auth client reads NEXT_PUBLIC_APP_URL, which is inlined at
// build time. Previews leave it unset, so fill it in from the same rule the
// server uses (the preview's branch address). An explicitly set value is
// never touched, and nothing is added when no address applies.
const derivedAppUrl = process.env.NEXT_PUBLIC_APP_URL
  ? undefined
  : resolveAppUrl(process.env);

const nextConfig: NextConfig = {
  env: derivedAppUrl ? { NEXT_PUBLIC_APP_URL: derivedAppUrl } : {},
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

export default nextConfig;
