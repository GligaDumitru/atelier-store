import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/db";
import { configuredAppUrl } from "@/lib/origin";

const appUrl = configuredAppUrl();

if (!appUrl) {
  throw new Error("BETTER_AUTH_URL (or NEXT_PUBLIC_APP_URL) is not set");
}

const origin = new URL(appUrl);

const isLoopback =
  origin.hostname === "localhost" ||
  origin.hostname === "127.0.0.1" ||
  origin.hostname === "::1" ||
  origin.hostname === "[::1]";

const isHttps = origin.protocol === "https:";

// Secure cookies are derived from the scheme, so a plain-HTTP origin silently
// turns them off. That is fine for loopback development and unacceptable
// anywhere else, so refuse to start instead of serving sessions in the clear.
if (!isHttps && !isLoopback && process.env.NODE_ENV === "production") {
  throw new Error(
    `Refusing to start: BETTER_AUTH_URL must be https:// outside loopback development (got ${appUrl})`,
  );
}

// src/lib/auth-client.ts builds the browser client from NEXT_PUBLIC_APP_URL.
// If that differs from BETTER_AUTH_URL, auth POSTs arrive with an Origin this
// server would otherwise reject as INVALID_ORIGIN, so trust both. Both are
// operator-supplied configuration, never request data.
const trustedOrigins = [
  ...new Set(
    [appUrl, process.env.NEXT_PUBLIC_APP_URL].filter((value): value is string =>
      Boolean(value),
    ),
  ),
];

// The secret is read from BETTER_AUTH_SECRET and deliberately never passed
// here, so it cannot reach the repository. Better Auth only *throws* on its
// own hardcoded default secret, and only when NODE_ENV is exactly
// "production"; a short or low-entropy value merely logs a warning and runs.
// So the environment value has to be real random bytes
// (`openssl rand -base64 32`). Treat it as a full-trust key: it signs the
// HS256 email-verification and change-email tokens that the unauthenticated
// GET /verify-email accepts, so a leaked secret means account takeover even
// though sessions themselves are checked against the database.
// Rotation uses BETTER_AUTH_SECRETS with versioned `<version>:<secret>`
// entries, and invalidates every existing session cookie.
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "pg" }),
  // Pin the origin. Left unset, Better Auth derives it from request headers
  // and builds its trusted-origin list from that.
  baseURL: appUrl,
  trustedOrigins,
  // Better Auth's default logger prints whole error objects, and a failed
  // session query lists its params, the session token among them. Its
  // messages go through the allowlist logger instead (spec 0003, AC-10/11).
  // Loaded on first use, not imported: `log` is `server-only`, and the
  // `npx auth generate` CLI loads this file outside Next.
  logger: {
    log: (level, message, ...args) => {
      void import("@/lib/log")
        .then(({ logAuthMessage }) => logAuthMessage(level, message, ...args))
        .catch(() => {});
    },
  },
  user: {
    additionalFields: {
      // Authorization role. `input: false` keeps it out of the sign-up and
      // update-user bodies, so no HTTP request can grant itself "admin";
      // roles change only through `npm run auth:set-role`.
      role: {
        type: "string",
        required: false,
        defaultValue: "customer",
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    // No email verification in v1, so sign-up signs the shopper straight in.
    autoSignIn: true,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7,
    updateAge: 60 * 60 * 24,
    // Leave cookieCache off. Enabling it makes the secret a direct
    // session-forgery key, because the cached session is trusted without a
    // database lookup.
  },
  // Rate limiting otherwise only switches on when NODE_ENV === "production",
  // which would hide the limits during development. Counters live in the
  // `rateLimit` table so they hold across serverless instances; in-memory
  // counters are per-instance and reset on every cold start.
  //
  // The limiter runs in the HTTP router, so it only covers requests to
  // /api/auth/*. Server code calling `auth.api.signInEmail` directly bypasses
  // it — keep sign-in and sign-up on the client (`authClient`).
  rateLimit: {
    enabled: true,
    storage: "database",
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 60, max: 3 },
    },
  },
  advanced: {
    // Keyed off the origin's scheme rather than NODE_ENV, so a production
    // build served over http://localhost does not try to set Secure cookies.
    // The guard above is what stops this from silently weakening a real
    // deployment.
    useSecureCookies: isHttps,
  },
  plugins: [nextCookies()],
});

export type Session = typeof auth.$Infer.Session;

export const roles = ["customer", "admin"] as const;
export type Role = (typeof roles)[number];
