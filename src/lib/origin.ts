/**
 * The site's absolute origin, for links that leave the page: Stripe's
 * success/cancel URLs and the product page's structured data. Taken from
 * config, never from request headers, so a spoofed Host can't point shoppers
 * or search engines elsewhere.
 */
export function appOrigin(): string {
  const url = process.env.BETTER_AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (!url) throw new Error("BETTER_AUTH_URL or NEXT_PUBLIC_APP_URL must be set");
  return new URL(url).origin;
}
