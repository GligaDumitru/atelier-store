// Applies the migrations in ./drizzle. The one way any environment migrates:
// CI, every Vercel build (`npm run db:migrate && npm run build`) and manual
// runs all come through here, never through `drizzle-kit migrate`.
//
//   npm run db:migrate
//
// Guards:
// - Connects with DATABASE_URL_UNPOOLED when set (Neon's direct host), else
//   DATABASE_URL, and prints the host so a log always shows which database
//   was touched.
// - If MIGRATE_EXPECT_HOST is set and the host differs, it refuses before
//   connecting. Production sets it, so a build can never migrate the wrong
//   project; pass it inline on manual production runs too.
// - Only one migration runs against a database at a time: an advisory lock
//   is held for the whole run, and a second build waits for it (up to five
//   minutes). Once the lock is held, each migration statement may wait at
//   most ten seconds on a table lock, so live traffic never queues behind a
//   migration for long. Either timeout fails the build with a message to
//   redeploy.
//
// The lock is transaction scoped (`pg_advisory_xact_lock`), not session
// scoped, because CI only has a pooled URL: through Neon's pooler a session
// lock and its unlock can land on different server connections and leak.
// The run happens on one connection inside one transaction that is opened
// here, so Drizzle's read of the last applied migration is covered too.
// Drizzle's migrator then sends its own BEGIN (Postgres only warns, since a
// transaction is already open) and its COMMIT or ROLLBACK ends ours, which
// releases the lock.
//
// .env.local and .env are read only when no database URL is in the
// environment, so a URL passed inline is never paired with a value from a
// local file (for example a dev DATABASE_URL_UNPOOLED next to a production
// DATABASE_URL).

import { pathToFileURL } from "node:url";
import { Client } from "@neondatabase/serverless";
import { config } from "dotenv";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";

/** Fixed key for the migration advisory lock. Any constant works, as long as nothing else uses it. */
export const MIGRATION_LOCK_KEY = 731_204_001;

/** How long a build waits for the advisory lock, i.e. for another build's migration. */
const ADVISORY_LOCK_TIMEOUT = "5min";

/** How long a migration statement waits on a table lock once the advisory lock is held. */
const STATEMENT_LOCK_TIMEOUT = "10s";

/** Postgres SQLSTATE `lock_not_available`, raised when a lock_timeout expires. */
const LOCK_NOT_AVAILABLE = "55P03";

export const LOCK_TIMEOUT_MESSAGE =
  "Migration stopped: it waited too long for another migration or a table lock. Nothing was applied. Redeploy to try again.";

/**
 * True when the error, or any error in its `cause` chain, is a lock timeout.
 * The driver raises it directly while waiting for the advisory lock; Drizzle
 * wraps it in a DrizzleQueryError when a migration statement times out.
 */
export function isLockTimeout(error: unknown): boolean {
  for (let e = error, depth = 0; e && depth < 5; depth++) {
    if (typeof e !== "object") return false;
    if ((e as { code?: unknown }).code === LOCK_NOT_AVAILABLE) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export type MigrateEnv = {
  [name: string]: string | undefined;
  DATABASE_URL?: string;
  DATABASE_URL_UNPOOLED?: string;
  MIGRATE_EXPECT_HOST?: string;
};

/** Which database to migrate. Throws when none is set or the host guard fails. */
export function migrationTarget(env: MigrateEnv): {
  url: string;
  host: string;
} {
  const url = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!url)
    throw new Error("DATABASE_URL (or DATABASE_URL_UNPOOLED) is not set");

  const host = new URL(url).hostname;
  const expected = env.MIGRATE_EXPECT_HOST;
  if (expected && expected.toLowerCase() !== host.toLowerCase()) {
    throw new Error(
      `Refusing to migrate: the database host is ${host}, but MIGRATE_EXPECT_HOST is ${expected}`,
    );
  }

  return { url, host };
}

export async function runMigrations(
  env: MigrateEnv,
  log: (message: string) => void = console.log,
): Promise<void> {
  const { url, host } = migrationTarget(env);
  log(`Migrating the database on ${host}`);

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("begin");
    await client.query(`set local lock_timeout = '${ADVISORY_LOCK_TIMEOUT}'`);
    await client.query("select pg_advisory_xact_lock($1)", [
      MIGRATION_LOCK_KEY,
    ]);
    await client.query(`set local lock_timeout = '${STATEMENT_LOCK_TIMEOUT}'`);
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  } catch (error) {
    // Usually already rolled back by Drizzle; harmless if so.
    await client.query("rollback").catch(() => {});
    if (isLockTimeout(error))
      throw new Error(LOCK_TIMEOUT_MESSAGE, { cause: error });
    throw error;
  } finally {
    await client.end();
  }

  log("Migrations are up to date");
}

const isEntryPoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_UNPOOLED) {
    config({ path: ".env.local", quiet: true });
    config({ quiet: true });
  }

  runMigrations(process.env).catch((error: unknown) => {
    // Print the message and its causes, never the error object: Drizzle's
    // "Failed query" message hides the real reason in `cause`, and neither
    // carries the connection string.
    for (let e = error, depth = 0; e && depth < 5; depth++) {
      console.error(e instanceof Error ? e.message : String(e));
      e = e instanceof Error ? e.cause : undefined;
    }
    process.exit(1);
  });
}
