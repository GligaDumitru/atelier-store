// Runs the real Better Auth instance against the configured database:
// sign-up, sign-in, session lookup, sign-out, and that sign-up cannot grant
// itself a role. Opt-in because it writes rows:
//
//   RUN_DB_TESTS=1 npm run test
//
// Point DATABASE_URL (.env.local) at a dev or Neon branch database, never
// production. Every user it creates is deleted afterwards.

import { randomBytes } from "node:crypto";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

// nextCookies() writes cookies through next/headers, which only exists inside
// a Next request. Tests read Set-Cookie from the response headers instead.
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: () => {}, get: () => undefined }),
  headers: async () => new Headers(),
}));

const enabled = process.env.RUN_DB_TESTS === "1";
const runId = randomBytes(4).toString("hex");
const emailFor = (label: string) => `auth-test+${runId}-${label}@example.test`;
const password = "correct horse battery staple";

type Auth = typeof import("@/lib/auth").auth;
let auth: Auth;
const created: string[] = [];

/** `name=value` pairs from Set-Cookie, ready to send back as a Cookie header. */
const cookieFrom = (headers: Headers) =>
  headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

describe.skipIf(!enabled)("Better Auth against the database", () => {
  beforeAll(async () => {
    process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
    ({ auth } = await import("@/lib/auth"));

    // A cancelled CI run never reaches afterAll, so sweep up test users left
    // by earlier runs. Only rows over an hour old: a run that is still going
    // (another PR sharing this database) must keep its own users.
    const { and, like, lt } = await import("drizzle-orm");
    const { db } = await import("@/db");
    const { user } = await import("@/db/schema");
    await db
      .delete(user)
      .where(
        and(
          like(user.email, "auth-test+%@example.test"),
          lt(user.createdAt, new Date(Date.now() - 60 * 60 * 1000)),
        ),
      );
  });

  afterAll(async () => {
    if (!enabled || created.length === 0) return;
    const { inArray } = await import("drizzle-orm");
    const { db } = await import("@/db");
    const { user } = await import("@/db/schema");
    // Sessions and accounts cascade.
    await db.delete(user).where(inArray(user.email, created));
  });

  it("signs up as a customer and ignores a role in the body", async () => {
    const email = emailFor("signup");
    created.push(email);

    const { headers, response } = await auth.api.signUpEmail({
      body: { name: "Test Shopper", email, password, role: "admin" } as never,
      returnHeaders: true,
    });

    expect(response.user.role).toBe("customer");
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookieFrom(headers) }),
    });
    expect(session?.user.email).toBe(email);
    expect(session?.user.role).toBe("customer");
  });

  it("signs in, keeps the session, and signs out", async () => {
    const email = emailFor("signin");
    created.push(email);
    await auth.api.signUpEmail({
      body: { name: "Returning", email, password },
    });

    const { headers } = await auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    const cookie = new Headers({ cookie: cookieFrom(headers) });

    expect((await auth.api.getSession({ headers: cookie }))?.user.email).toBe(
      email,
    );

    await auth.api.signOut({ headers: cookie });
    expect(await auth.api.getSession({ headers: cookie })).toBeNull();
  });

  it("rejects a wrong password", async () => {
    const email = emailFor("wrongpw");
    created.push(email);
    await auth.api.signUpEmail({ body: { name: "Careful", email, password } });

    await expect(
      auth.api.signInEmail({ body: { email, password: "not the password" } }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("returns no session for a forged cookie", async () => {
    const forged = new Headers({
      cookie: "better-auth.session_token=forged.value",
    });
    expect(await auth.api.getSession({ headers: forged })).toBeNull();
  });
});
