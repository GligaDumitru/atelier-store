// Guard for spec 0003 (AC-10): server code logs only through src/lib/log.ts.
// No `console` call may appear in src/ outside the logger and the CLI scripts
// in src/db/, and only the logger, the two instrumentation files and the
// shared error view may import the Sentry SDK. New files are scanned
// automatically, so a stray console.log fails here, not in production logs.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SRC = join(ROOT, "src");

const CONSOLE_ALLOWED = ["src/lib/log.ts"];
const CONSOLE_ALLOWED_DIRS = ["src/db/"];
const SENTRY_ALLOWED = [
  "src/lib/log.ts",
  "src/instrumentation.ts",
  "src/instrumentation-client.ts",
  "src/components/error-view.tsx",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({
  path: relative(ROOT, path).split(sep).join("/"),
  text: readFileSync(path, "utf8"),
}));

/** A call or reference such as `console.error(`, `console["log"]`, `globalThis.console`. */
const CONSOLE_USE = /\bconsole\s*(\.\s*\w+\s*\(|\[)|\bglobalThis\.console\b/;
/** A value import of the Sentry SDK (type only imports are fine). */
const SENTRY_IMPORT =
  /import\s+(?!type\b)[^;]*from\s+["']@sentry\/[\w-]+["']|require\(\s*["']@sentry\//;

describe("logging guard", () => {
  it("finds the source files", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("has no console call outside the logger and the db scripts", () => {
    const offenders = files
      .filter(
        ({ path }) =>
          !CONSOLE_ALLOWED.includes(path) &&
          !CONSOLE_ALLOWED_DIRS.some((dir) => path.startsWith(dir)),
      )
      .filter(({ text }) => CONSOLE_USE.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("imports the Sentry SDK only in the allowed files", () => {
    const offenders = files
      .filter(({ path }) => !SENTRY_ALLOWED.includes(path))
      .filter(({ text }) => SENTRY_IMPORT.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("catches the patterns it is meant to catch", () => {
    expect(CONSOLE_USE.test('console.error("x")')).toBe(true);
    expect(CONSOLE_USE.test("console .log (x)")).toBe(true);
    expect(CONSOLE_USE.test('console["warn"](x)')).toBe(true);
    expect(CONSOLE_USE.test("globalThis.console")).toBe(true);
    expect(CONSOLE_USE.test("only passes it to `console.error`.")).toBe(false);
    expect(
      SENTRY_IMPORT.test('import * as Sentry from "@sentry/nextjs";'),
    ).toBe(true);
    expect(
      SENTRY_IMPORT.test('import type { Event } from "@sentry/nextjs";'),
    ).toBe(false);
  });
});
