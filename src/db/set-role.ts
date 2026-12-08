// Grants or revokes the admin role. This is the only way a role changes:
// `user.role` is `input: false` in Better Auth, so no HTTP request can set it.
//
//   npm run auth:set-role -- someone@example.com admin
//   npm run auth:set-role -- someone@example.com customer
//
// Also signs the user out everywhere, so no session outlives the change.
// Relative, lazy imports for the same reasons as ./seed.ts.

import { config } from "dotenv";

config({ path: ".env.local" });
config();

// Mirrors `roles` in src/lib/auth.ts (not imported: that module needs the Next
// build's `@/` alias). The `user_role_check` constraint rejects anything else.
const roles = ["customer", "admin"] as const;

async function main() {
  const [email, role] = process.argv.slice(2);

  if (!email || !roles.includes(role as (typeof roles)[number])) {
    console.error(
      `Usage: npm run auth:set-role -- <email> <${roles.join("|")}>`,
    );
    process.exit(1);
  }

  const { eq } = await import("drizzle-orm");
  const { db } = await import("./index");
  const { session, user } = await import("./schema");

  const [updated] = await db
    .update(user)
    .set({ role, updatedAt: new Date() })
    .where(eq(user.email, email.toLowerCase()))
    .returning({ id: user.id, email: user.email, role: user.role });

  if (!updated) {
    console.error(`No user with email ${email}. They must sign up first.`);
    process.exit(1);
  }

  const revoked = await db
    .delete(session)
    .where(eq(session.userId, updated.id))
    .returning({ id: session.id });

  console.log(
    `${updated.email} is now ${updated.role}; ended ${revoked.length} session(s).`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
