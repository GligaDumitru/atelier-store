// The one rule for the site's address. Pure and free of `@/` imports, so
// next.config.ts can import it by relative path as well as src/lib/origin.ts.
//
// Every input is operator configuration or a Vercel system variable, never
// request data, so a spoofed Host header can't change it.

export type AppUrlEnv = {
  [name: string]: string | undefined;
  BETTER_AUTH_URL?: string;
  NEXT_PUBLIC_APP_URL?: string;
  VERCEL_ENV?: string;
  VERCEL_BRANCH_URL?: string;
};

/**
 * The site URL, or undefined when none is configured (callers then refuse
 * to start).
 *
 * 1. An explicit `BETTER_AUTH_URL`, else `NEXT_PUBLIC_APP_URL`, always wins.
 * 2. Otherwise, on a Vercel preview only, the preview's branch address.
 *    That address stays the same across pushes to the branch, so sign in
 *    and Stripe redirects keep working. A deployment's own address is not
 *    supported.
 * 3. Otherwise undefined. Production never falls back to a vercel.app
 *    address, and a preview without a branch address (a CLI deploy) fails.
 *
 * Empty strings count as unset.
 */
export function resolveAppUrl(env: AppUrlEnv): string | undefined {
  const explicit = env.BETTER_AUTH_URL || env.NEXT_PUBLIC_APP_URL;
  if (explicit) return explicit;

  if (env.VERCEL_ENV === "preview" && env.VERCEL_BRANCH_URL) {
    return `https://${env.VERCEL_BRANCH_URL}`;
  }

  return undefined;
}
