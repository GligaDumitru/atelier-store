// Pins the developer tooling setup from spec 0002: `next` and
// `eslint-config-next` stay on one exact version (AC-6), Dependabot proposes
// them together (AC-7), and the required CI job runs the format check and the
// audit gate (AC-3, AC-8). The YAML files are matched as text, without a YAML
// parser, like tests/preview-db-cleanup.test.ts.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};
const dependabot = readFileSync(".github/dependabot.yml", "utf8");
const ci = readFileSync(".github/workflows/ci.yml", "utf8");

const EXACT = /^\d+\.\d+\.\d+$/;

describe("next and eslint-config-next", () => {
  const next = pkg.dependencies.next;
  const eslintConfigNext = pkg.devDependencies["eslint-config-next"];

  it("are pinned to an exact version", () => {
    expect(next).toMatch(EXACT);
    expect(eslintConfigNext).toMatch(EXACT);
  });

  it("are on the same version", () => {
    expect(eslintConfigNext).toBe(next);
  });
});

describe("Dependabot", () => {
  /** The npm entry's `groups:` block, up to the next top level key. */
  const npmGroups = (() => {
    const start = dependabot.indexOf("    groups:");
    const end = dependabot.indexOf("    ignore:", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return dependabot.slice(start, end);
  })();

  it("groups next and eslint-config-next before dev-dependencies", () => {
    const nextGroup = npmGroups.indexOf("      next:");
    const devGroup = npmGroups.indexOf("      dev-dependencies:");
    expect(nextGroup).toBeGreaterThan(-1);
    expect(nextGroup).toBeLessThan(devGroup);

    const body = npmGroups.slice(nextGroup, devGroup);
    expect(body).toMatch(/patterns: \[next, eslint-config-next\]/);
    expect(body).toMatch(/update-types: \[minor, patch\]/);
    expect(body).not.toMatch(/dependency-type:/);
  });
});

describe("CI check job", () => {
  it("runs the format check", () => {
    expect(ci).toMatch(/^\s+run: npm run format:check$/m);
  });

  it("fails on high or critical advisories", () => {
    expect(ci).toMatch(/^\s+run: npm audit --audit-level=high$/m);
  });

  it("keeps the required job name", () => {
    expect(ci).toMatch(/^\s+name: Lint, typecheck, test, build$/m);
  });
});
