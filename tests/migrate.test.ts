import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const clientUrls: string[] = [];

vi.mock("@neondatabase/serverless", () => ({
  Client: class {
    constructor({ connectionString }: { connectionString: string }) {
      clientUrls.push(connectionString);
    }
    async connect() {
      calls.push("connect");
    }
    async query(text: string, params?: unknown[]) {
      calls.push(params ? `${text} ${JSON.stringify(params)}` : text);
      return { rows: [] };
    }
    async end() {
      calls.push("end");
    }
  },
}));

const migrate = vi.fn(async () => {
  calls.push("migrate");
});
vi.mock("drizzle-orm/neon-serverless/migrator", () => ({ migrate }));

const {
  LOCK_TIMEOUT_MESSAGE,
  MIGRATION_LOCK_KEY,
  isLockTimeout,
  migrationTarget,
  runMigrations,
} = await import("@/db/migrate");

const pooled =
  "postgresql://u:p@ep-dev-123-pooler.eu-central-1.aws.neon.tech/neondb";
const direct = "postgresql://u:p@ep-dev-123.eu-central-1.aws.neon.tech/neondb";
const quiet = () => {};

beforeEach(() => {
  calls.length = 0;
  clientUrls.length = 0;
  migrate.mockClear();
});

describe("migrationTarget", () => {
  it("prefers the unpooled URL", () => {
    expect(
      migrationTarget({ DATABASE_URL: pooled, DATABASE_URL_UNPOOLED: direct }),
    ).toEqual({ url: direct, host: "ep-dev-123.eu-central-1.aws.neon.tech" });
  });

  it("falls back to DATABASE_URL", () => {
    expect(migrationTarget({ DATABASE_URL: pooled }).host).toBe(
      "ep-dev-123-pooler.eu-central-1.aws.neon.tech",
    );
  });

  it("refuses when no URL is set", () => {
    expect(() => migrationTarget({})).toThrow(/DATABASE_URL/);
  });

  it("accepts the expected host, ignoring case", () => {
    expect(
      migrationTarget({
        DATABASE_URL_UNPOOLED: direct,
        MIGRATE_EXPECT_HOST: "EP-DEV-123.eu-central-1.aws.neon.tech",
      }).url,
    ).toBe(direct);
  });
});

describe("runMigrations", () => {
  it("refuses a host mismatch before connecting", async () => {
    await expect(
      runMigrations(
        {
          DATABASE_URL_UNPOOLED: direct,
          MIGRATE_EXPECT_HOST: "ep-prod-999.eu-central-1.aws.neon.tech",
        },
        quiet,
      ),
    ).rejects.toThrow(/Refusing to migrate/);
    expect(clientUrls).toEqual([]);
    expect(calls).toEqual([]);
    expect(migrate).not.toHaveBeenCalled();
  });

  it("migrates inside a transaction that holds the advisory lock", async () => {
    const log = vi.fn();
    await runMigrations(
      { DATABASE_URL: pooled, DATABASE_URL_UNPOOLED: direct },
      log,
    );

    expect(clientUrls).toEqual([direct]);
    expect(calls).toEqual([
      "connect",
      "begin",
      "set local lock_timeout = '5min'",
      `select pg_advisory_xact_lock($1) [${MIGRATION_LOCK_KEY}]`,
      "set local lock_timeout = '10s'",
      "migrate",
      "end",
    ]);
    expect(migrate).toHaveBeenCalledWith(expect.anything(), {
      migrationsFolder: "./drizzle",
    });
    expect(log).toHaveBeenCalledWith(
      "Migrating the database on ep-dev-123.eu-central-1.aws.neon.tech",
    );
  });

  it("rolls back, disconnects and rethrows when a migration fails", async () => {
    migrate.mockImplementationOnce(async () => {
      calls.push("migrate");
      throw new Error("bad migration");
    });

    await expect(
      runMigrations({ DATABASE_URL: pooled }, quiet),
    ).rejects.toThrow("bad migration");
    expect(calls.slice(-3)).toEqual(["migrate", "rollback", "end"]);
  });

  it("gives the redeploy message when a migration statement hits the lock timeout", async () => {
    const timeout = Object.assign(
      new Error("canceling statement due to lock timeout"),
      {
        code: "55P03",
      },
    );
    migrate.mockImplementationOnce(async () => {
      calls.push("migrate");
      // Drizzle wraps driver errors and keeps the original as `cause`.
      throw new Error("Failed query: alter table ...", { cause: timeout });
    });

    const error = await runMigrations({ DATABASE_URL: pooled }, quiet).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(LOCK_TIMEOUT_MESSAGE);
    expect(error.message).toMatch(/Redeploy/);
    expect(calls.slice(-3)).toEqual(["migrate", "rollback", "end"]);
  });
});

describe("npm run db:migrate (the script Vercel builds run)", () => {
  // Runs the real entry point in a child process. The host check fails before
  // any connection is opened, so no database is touched.
  const runScript = (env: Record<string, string>) =>
    spawnSync(process.execPath, ["--import", "tsx", "src/db/migrate.ts"], {
      encoding: "utf8",
      env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", ...env },
      timeout: 30_000,
    });

  it("exits non-zero on a host mismatch, which fails the build (covers: AC-3)", () => {
    const result = runScript({
      DATABASE_URL_UNPOOLED:
        "postgresql://owner:s3cret-pass@ep-dev-123.eu-central-1.aws.neon.tech/neondb",
      MIGRATE_EXPECT_HOST: "ep-prod-999.eu-central-1.aws.neon.tech",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Refusing to migrate: the database host is ep-dev-123.eu-central-1.aws.neon.tech, but MIGRATE_EXPECT_HOST is ep-prod-999.eu-central-1.aws.neon.tech",
    );
  });

  it("never prints the connection string or its password", () => {
    const result = runScript({
      DATABASE_URL_UNPOOLED:
        "postgresql://owner:s3cret-pass@ep-dev-123.eu-central-1.aws.neon.tech/neondb",
      MIGRATE_EXPECT_HOST: "ep-prod-999.eu-central-1.aws.neon.tech",
    });

    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain("s3cret-pass");
    expect(output).not.toContain("postgresql://");
  });
});

describe("isLockTimeout", () => {
  it("finds 55P03 on the error or anywhere in its cause chain", () => {
    const direct = Object.assign(new Error("lock timeout"), { code: "55P03" });
    expect(isLockTimeout(direct)).toBe(true);
    expect(isLockTimeout(new Error("wrapped", { cause: direct }))).toBe(true);
  });

  it("ignores other errors", () => {
    expect(
      isLockTimeout(Object.assign(new Error("x"), { code: "42P01" })),
    ).toBe(false);
    expect(isLockTimeout(new Error("plain"))).toBe(false);
    expect(isLockTimeout(undefined)).toBe(false);
    expect(isLockTimeout("55P03")).toBe(false);
  });
});
