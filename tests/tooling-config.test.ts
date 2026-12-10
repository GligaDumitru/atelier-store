// Pins the developer tooling setup from spec 0002: Prettier's scripts, pins
// and ignore list (AC-1), the required CI job runs the format check and the
// audit gate (AC-3, AC-8), the lefthook pre-commit hook (AC-4), `next` and
// `eslint-config-next` stay on one exact version (AC-6), Dependabot proposes
// them together (AC-7), the editor settings (AC-11) and the blame ignore list
// (AC-12). The YAML files are matched as text, without a YAML parser, like
// tests/preview-db-cleanup.test.ts.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { getFileInfo } from "prettier";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  engines: { node: string };
  scripts: Record<string, string>;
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

describe("Prettier", () => {
  // covers: AC-1
  it("has a write script and a check script over the whole repo", () => {
    expect(pkg.scripts.format).toBe("prettier --write .");
    expect(pkg.scripts["format:check"]).toBe("prettier --check .");
  });

  // covers: AC-1 (formatter output can change between minors)
  it("pins Prettier and both plugins to an exact version", () => {
    for (const name of [
      "prettier",
      "@ianvs/prettier-plugin-sort-imports",
      "prettier-plugin-tailwindcss",
    ]) {
      expect(pkg.devDependencies[name], name).toMatch(EXACT);
    }
  });

  // covers: AC-1
  it("loads the Tailwind plugin last", () => {
    const config = JSON.parse(readFileSync(".prettierrc.json", "utf8")) as {
      plugins: string[];
    };
    expect(config.plugins).toEqual([
      "@ianvs/prettier-plugin-sort-imports",
      "prettier-plugin-tailwindcss",
    ]);
  });

  // covers: AC-1
  it.each([
    "src/lib/cart-core.ts",
    "src/components/add-to-bag.tsx",
    "eslint.config.mjs",
    "vitest.config.mts",
    "src/app/globals.css",
    "tsconfig.json",
    "vercel.json",
    ".github/workflows/ci.yml",
    "lefthook.yml",
  ])("formats %s", async (file) => {
    const info = await getFileInfo(file, { ignorePath: ".prettierignore" });
    expect(info.ignored).toBe(false);
    expect(info.inferredParser).not.toBeNull();
  });

  // covers: AC-1
  it.each([
    "README.md",
    "AGENTS.md",
    "drizzle/0000_quick_dust.sql",
    "drizzle/meta/0000_snapshot.json",
    "package.json",
    "package-lock.json",
    "next-env.d.ts",
    ".claude/settings.json",
    ".agents/skills/example/SKILL.md",
    "skills-lock.json",
    "docs/reviews/2026-12-10-hosting-environments.md",
  ])("leaves %s alone", async (file) => {
    const info = await getFileInfo(file, { ignorePath: ".prettierignore" });
    expect(info.ignored).toBe(true);
  });
});

describe("lefthook pre-commit hook", () => {
  const lefthook = readFileSync("lefthook.yml", "utf8");
  const eslintJob = lefthook.indexOf("- name: eslint");
  const prettierJob = lefthook.indexOf("- name: prettier");

  // covers: AC-4
  it("is a dev dependency, so npm install sets it up", () => {
    expect(pkg.devDependencies.lefthook).toBeDefined();
  });

  // covers: AC-4
  it("runs the jobs in order and stops on a failure", () => {
    expect(lefthook).toMatch(/^pre-commit:\n\s+piped: true$/m);
  });

  // covers: AC-4
  it("runs ESLint before Prettier, so Prettier has the last word", () => {
    expect(eslintJob).toBeGreaterThan(-1);
    expect(prettierJob).toBeGreaterThan(eslintJob);
  });

  // covers: AC-4
  it("fixes only staged files and restages them", () => {
    const eslint = lefthook.slice(eslintJob, prettierJob);
    const prettier = lefthook.slice(prettierJob);

    expect(eslint).toMatch(/run: npx eslint --fix .*\{staged_files\}$/m);
    expect(eslint).toMatch(/glob: "\*\.\{ts,tsx,js,mjs,mts\}"/);
    expect(eslint).toMatch(/stage_fixed: true/);

    expect(prettier).toMatch(
      /run: npx prettier --write --ignore-unknown \{staged_files\}$/m,
    );
    expect(prettier).toMatch(/stage_fixed: true/);
  });

  // covers: AC-5 (lefthook's own postinstall skips when CI is set; a script
  // of ours would not)
  it("is not installed by a script of our own", () => {
    for (const name of ["prepare", "postinstall", "preinstall"]) {
      expect(pkg.scripts[name] ?? "", name).not.toMatch(/lefthook/);
    }
  });
});

describe("editor setup", () => {
  const PRETTIER = "esbenp.prettier-vscode";
  const settings = JSON.parse(
    readFileSync(".vscode/settings.json", "utf8"),
  ) as Record<string, unknown> & {
    "editor.codeActionsOnSave": Record<string, string>;
  };

  // covers: AC-11
  it("formats with Prettier on save", () => {
    expect(settings["editor.defaultFormatter"]).toBe(PRETTIER);
    expect(settings["editor.formatOnSave"]).toBe(true);
  });

  // covers: AC-11 (a user level language setting cannot override it)
  it.each([
    "javascript",
    "javascriptreact",
    "typescript",
    "typescriptreact",
    "json",
    "jsonc",
    "css",
    "yaml",
  ])("pins Prettier for [%s]", (language) => {
    const block = settings[`[${language}]`] as
      Record<string, unknown> | undefined;
    expect(block?.["editor.defaultFormatter"]).toBe(PRETTIER);
  });

  // covers: AC-11 (otherwise a save fights the import order of AC-13)
  it("turns off the editor's own import sorting, everywhere it is set", () => {
    const blocks = [
      settings["editor.codeActionsOnSave"],
      ...Object.entries(settings)
        .filter(([key]) => key.startsWith("["))
        .map(
          ([, block]) =>
            (block as Record<string, unknown>)["editor.codeActionsOnSave"],
        )
        .filter(Boolean),
    ] as Record<string, string>[];

    for (const actions of blocks) {
      expect(actions["source.organizeImports"]).toBe("never");
      expect(actions["source.sortImports"]).toBe("never");
      expect(actions["source.fixAll.eslint"]).toBe("explicit");
    }
  });

  // covers: AC-11
  it("recommends the Prettier and ESLint extensions", () => {
    const { recommendations } = JSON.parse(
      readFileSync(".vscode/extensions.json", "utf8"),
    ) as { recommendations: string[] };
    expect(recommendations).toEqual(
      expect.arrayContaining([PRETTIER, "dbaeumer.vscode-eslint"]),
    );
  });

  // covers: AC-11
  it("pins Node 24 in .nvmrc, inside the engines range", () => {
    const nvmrc = readFileSync(".nvmrc", "utf8").trim();
    expect(nvmrc).toBe("24");
    expect(pkg.engines.node).toBe(">=22 <25");
  });

  // covers: AC-11
  it("has an .editorconfig at the root with LF line endings", () => {
    const editorconfig = readFileSync(".editorconfig", "utf8");
    expect(editorconfig).toMatch(/^root = true$/m);
    expect(editorconfig).toMatch(/^end_of_line = lf$/m);
  });
});

describe(".git-blame-ignore-revs", () => {
  const revs = readFileSync(".git-blame-ignore-revs", "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  const shallow = (() => {
    try {
      return (
        execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
          encoding: "utf8",
        }).trim() !== "false"
      );
    } catch {
      return true;
    }
  })();

  // covers: AC-12
  it("lists at least one commit, each as a full hash", () => {
    expect(revs.length).toBeGreaterThan(0);
    for (const rev of revs) expect(rev).toMatch(/^[0-9a-f]{40}$/);
  });

  // covers: AC-12. CI checks out one commit only, so this runs locally.
  it.skipIf(shallow)("lists only formatting commits", () => {
    for (const rev of revs) {
      const subject = execFileSync("git", ["log", "-1", "--format=%s", rev], {
        encoding: "utf8",
      }).trim();
      expect(subject, rev).toMatch(/^style(\(.+\))?: /);
    }
  });
});
