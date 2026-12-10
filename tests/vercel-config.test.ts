// vercel.json is the deploy contract of spec 0001 (hosting & environments).
// These tests read the committed file and run its ignore command for real,
// so a change to the region, the build order or the Dependabot skip shows up
// here instead of in a production build.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type VercelConfig = {
  regions?: string[];
  buildCommand?: string;
  ignoreCommand?: string;
};

const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as VercelConfig;
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts: Record<string, string>;
};

/** Runs the ignore command the way Vercel does; exit 0 skips the build. */
const ignoreExitCode = (ref: string): number | null =>
  spawnSync("sh", ["-c", vercel.ignoreCommand ?? "exit 1"], {
    env: { ...process.env, VERCEL_GIT_COMMIT_REF: ref },
  }).status;

describe("vercel.json", () => {
  it("runs functions only in fra1 (covers: AC-1)", () => {
    expect(vercel.regions).toEqual(["fra1"]);
  });

  it("migrates before building, and a failed migration stops the build (covers: AC-3)", () => {
    expect(vercel.buildCommand).toBe("npm run db:migrate && npm run build");
  });

  it("migrates through the guarded wrapper, never drizzle-kit (covers: AC-3)", () => {
    expect(pkg.scripts["db:migrate"]).toBe("tsx src/db/migrate.ts");
  });

  it.each([
    "dependabot/npm_and_yarn/next-16.5.0",
    "dependabot/github_actions/actions/checkout-5",
  ])("skips the deploy for the Dependabot branch %s (covers: AC-9)", (ref) => {
    expect(ignoreExitCode(ref)).toBe(0);
  });

  it.each([
    "main",
    "feat/hosting-environments",
    "dependabot",
    "fix/dependabot/oops",
    "",
  ])("builds the branch %j (covers: AC-1, AC-2)", (ref) => {
    expect(ignoreExitCode(ref)).toBe(1);
  });
});
