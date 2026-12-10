import { resolveAppUrl } from "./app-url";

/**
 * The site URL from config: BETTER_AUTH_URL, else NEXT_PUBLIC_APP_URL, else
 * (on a Vercel preview only) the preview's branch address. The rule lives in
 * `resolveAppUrl`; undefined when nothing applies.
 */
export const configuredAppUrl = (): string | undefined =>
  resolveAppUrl(process.env);

/**
 * The site's absolute origin, for links that leave the page: Stripe's
 * success/cancel URLs and the product page's structured data. Taken from
 * config, never from request headers, so a spoofed Host can't point shoppers
 * or search engines elsewhere.
 */
export function appOrigin(): string {
  const url = configuredAppUrl();
  if (!url)
    throw new Error("BETTER_AUTH_URL or NEXT_PUBLIC_APP_URL must be set");
  return new URL(url).origin;
}
