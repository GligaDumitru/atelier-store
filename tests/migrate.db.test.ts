// The migration wrapper against a real database: the advisory lock really
// makes a second migration wait, and Drizzle's own COMMIT really ends the
// wrapper's transaction (which releases the lock). Unit tests mock the
// driver, so only this file notices if a drizzle-orm upgrade changes how
// `migrate()` opens its transaction. Opt-in, like the other DB tests:
//
//   RUN_DB_TESTS=1 npm run test
//
// It runs through the pooled DATABASE_URL on purpose, because that is what CI
// migrates through. Point it at a dev or Neon branch, never production. It
// changes no data: migrations are already applied by then, so the run only
// takes and releases the lock.

import { readFileSync } from "node:fs";
import { Client } from "@neondatabase/serverless";
import { config } from "dotenv";
import { afterEach, describe, expect, it } from "vitest";
import { MIGRATION_LOCK_KEY, runMigrations } from "@/db/migrate";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const enabled = process.env.RUN_DB_TESTS === "1";
const url = process.env.DATABASE_URL ?? "";

const clients: Client[] = [];
const connect = async () => {
  const client = new Client({ connectionString: url });
  clients.push(client);
  await client.connect();
  return client;
};

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.query("rollback").catch(() => {});
    await client.end().catch(() => {});
  }
});

const latestMigration = (): number => {
  const journal = JSON.parse(
    readFileSync("drizzle/meta/_journal.json", "utf8"),
  ) as {
    entries: { when: number }[];
  };
  return Math.max(...journal.entries.map((entry) => entry.when));
};

describe.skipIf(!enabled)(
  "migration wrapper against the database",
  { timeout: 60_000 },
  () => {
    it("waits for a migration lock held elsewhere, then finishes once it is released", async () => {
      const holder = await connect();
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock($1)", [
        MIGRATION_LOCK_KEY,
      ]);

      const messages: string[] = [];
      let settled = false;
      const run = runMigrations({ DATABASE_URL: url }, (m) =>
        messages.push(m),
      ).finally(() => {
        settled = true;
      });

      // Long enough for the run to connect and reach the lock.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(settled).toBe(false);
      expect(messages).not.toContain("Migrations are up to date");

      await holder.query("commit");
      await run;
      expect(messages).toContain("Migrations are up to date");
    });

    it("releases the lock when it is done and records the latest migration", async () => {
      await runMigrations({ DATABASE_URL: url }, () => {});

      // Transaction scoped probe, so nothing can leak through the pooler.
      const probe = await connect();
      await probe.query("begin");
      const { rows } = await probe.query<{ locked: boolean }>(
        "select pg_try_advisory_xact_lock($1) as locked",
        [MIGRATION_LOCK_KEY],
      );
      expect(rows[0]?.locked).toBe(true);
      await probe.query("rollback");

      const applied = await probe.query<{ latest: string | null }>(
        "select max(created_at)::text as latest from drizzle.__drizzle_migrations",
      );
      expect(Number(applied.rows[0]?.latest)).toBe(latestMigration());
    });
  },
);
