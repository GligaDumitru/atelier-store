# 0002. Format with Prettier through lefthook and CI, align Next.js, gate audits and rewrite the README

**Date**: 2026-12-10
**Status**: In Progress

## Summary

You get one formatter (Prettier) that runs on every commit through a small git hook tool (lefthook) and is checked again in CI, so style never comes up in review again. It also sorts Tailwind classes and groups imports (Node built ins, then packages, then `@/` aliases, then relative paths), and the editor settings make a save in VS Code give the same result. `next` and `eslint-config-next` move together to 16.5.1 and stay pinned as a pair. CI fails on any new high or critical advisory. The four moderate ones that remain (dev only, inside `drizzle-kit`) are written down with a reason until `drizzle-kit` 1.0 is stable. The README becomes a short setup guide for a new developer. It ships as two PRs: first the big reformat on its own (so `git blame` can skip it), then everything else.

## Context

Scope feature 2 (Foundation, Beta). The repo has no formatter and no commit hooks, so formatting is whatever each editor or agent produces, and review comments spend time on it. The code already follows Prettier's defaults (double quotes, semicolons) but about a third of the lines in sampled files run past 80 columns, so the first format pass will touch many files.

Imports have no agreed order. The owner's own VS Code settings run TypeScript's Organize Imports and Sort Imports on save. Those sort by the raw path text, so `@/components/...` lands above `next/link`, which the owner does not want: packages should come first. Organize Imports also deletes unused imports, which no CLI step would do, so save and CI would disagree.

`eslint-config-next` is 16.5.0 while `next` is 16.4.5. Their lint rules are written for the matching framework release, and Dependabot's current groups let them move independently (`next` is a production minor, so it comes alone; `eslint-config-next` rides the dev group). 16.5.1 is the latest stable of both.

`npm audit` reports 4 moderate advisories, all in one chain: `drizzle-kit` 0.31.11 → `@esbuild-kit/esm-loader` → `@esbuild-kit/core-utils` → `esbuild` 0.18.20 (the dev server CORS issue). `drizzle-kit` is a dev dependency that runs only for `db:generate`, `db:push` and `db:studio`. It never ships in the Vercel runtime, and `db:migrate` uses `tsx`, not `drizzle-kit`. The only fix is `drizzle-kit` 1.0, which is still a release candidate and changes the migrations folder format that every Vercel build migrates from. There is no audit gate in CI today.

The README is still the create-next-app boilerplate. Real setup knowledge lives in `AGENTS.md` and `docs/deployment.md`, which are written for agents and for operating the deployment, not for someone cloning the repo for the first time.

Constraints: `main` is protected by a ruleset whose required check names are fixed (`Lint, typecheck, test, build` and others), so new CI work has to live inside the existing job to avoid a ruleset change. Vercel and Actions both run `npm ci` with `CI` set, so nothing in an install step may expect a `.git` folder or a person at the keyboard. PRs are squash merged.

## Requirements

**User stories**:
- As a developer (or an agent) committing code, I want staged files formatted and lint fixed automatically so that CI never fails on style.
- As a reviewer, I want CI to reject unformatted code and new high severity advisories so that neither reaches `main`.
- As a new developer, I want the README to take me from clone to a running store with passing tests.
- As the owner, I want `next` and its ESLint config to always be the same version so that lint rules match the framework.

**Acceptance criteria**:
- **AC-1**: Prettier (with `@ianvs/prettier-plugin-sort-imports` and `prettier-plugin-tailwindcss`) formats TS, TSX, JS, MJS, MTS, CSS, JSON and YAML files in the repo. Markdown, `drizzle/`, `package.json`, `package-lock.json`, generated files and agent skill folders are ignored. `npm run format` writes, `npm run format:check` exits non zero when any covered file is unformatted.
- **AC-2**: Every covered file in the repo is formatted after this feature. The reformat lands as its own PR (PR A), containing only the Prettier setup and its output, so its squash commit on `main` can be listed in `.git-blame-ignore-revs`.
- **AC-3**: The `Lint, typecheck, test, build` CI job runs `format:check` and fails the PR when it fails. No new job or required check name is added.
- **AC-4**: After `npm install`, a `git commit` runs a lefthook pre-commit hook that runs `eslint --fix` and then Prettier on staged files only, and restages the fixed files. Unstaged changes in a partially staged file are not added to the commit.
- **AC-5**: `npm ci` in CI and on Vercel (`CI` set) does not try to install git hooks and does not fail. A commit made with `--no-verify` is still caught by AC-3.
- **AC-6**: `next` and `eslint-config-next` are both pinned to exactly `16.5.1` in `package.json`, and a unit test fails if they are ever unequal or not exact.
- **AC-7**: Dependabot proposes `next` and `eslint-config-next` minor and patch updates together in one PR. Major updates still come one per PR.
- **AC-8**: The CI job runs `npm audit --audit-level=high` and fails on any high or critical advisory in any dependency. The current 4 moderates pass.
- **AC-9**: `docs/security/advisories.md` lists every advisory that `npm audit` reports at merge time, one row per GHSA id: id, title, severity, package path, why it is acceptable, and the condition for looking again (`drizzle-kit` 1.0 stable). It also states what to do when the gate goes red on a high advisory with no fix (see Key invariants).
- **AC-10**: The README explains, for a new developer: what the store is; prerequisites (Node 24 via `.nvmrc`, npm, a Neon account, the Stripe CLI); copying `.env.example` to `.env.local` and what each variable is for (names only, never values); creating a personal Neon dev branch and running `db:migrate` and `db:seed`; running the app; unit tests, `RUN_DB_TESTS=1` DB tests (dev branch only) and the CI checks; the hooks and format scripts; and links to `AGENTS.md`, `docs/deployment.md`, `docs/security/advisories.md` and `docs/scope/`.
- **AC-11**: The repo carries `.editorconfig`, `.vscode/settings.json` (Prettier as the default formatter, also per language for JS, TS, TSX, JSON, JSONC, CSS and YAML so user level language settings cannot override it; format on save; ESLint fix on save; `source.organizeImports` and `source.sortImports` set to `never`, so a save in this repo orders imports exactly as `format:check` expects) and `.vscode/extensions.json` (recommended extensions), plus `.nvmrc` with `24`.
- **AC-12**: `.git-blame-ignore-revs` lists PR A's squash commit, and `git blame` with it skips the reformat.
- **AC-13**: Formatting puts imports in four groups, in this order: Node built ins (including `node:` paths), third party packages, `@/` aliases, relative paths (`../` before `./`); alphabetical inside each group, no blank lines between groups. Type imports sort with value imports by path, with `type` written inline; there is no separate type group. Imports from the same module may be merged into one statement, but no import is ever dropped. A side effect import (`import "server-only"`, `import "./x.css"`) is a wall: imports above and below it are sorted separately, so the convention is to keep side effect imports at the top. Directives (`"use client"`, `"use server"`) stay first. Anything not stated here follows the plugin's defaults and is pinned by the import order test.

## Options considered

### Formatter: Prettier
The standard companion to `eslint-config-next`, whose defaults already match the code. **Pros**: familiar, formats YAML/JSON too, official Tailwind class sorting plugin. **Cons**: slower than native tools; one more Node dependency.

### Import order: TypeScript Organize Imports (`prettier-plugin-organize-imports`) vs a grouping sorter (`@ianvs/prettier-plugin-sort-imports`)
The first calls the same TypeScript feature the editor runs on save. **Pros**: identical to the editor's old behavior. **Cons**: sorts by path text only, so `@/` aliases land above `next/...`; also deletes unused imports inside a format step. The grouping sorter **Pros**: configurable groups (packages before aliases), keeps side effect imports in place, never deletes an import. **Cons**: the editor's own import actions must be turned off in this repo, or they fight it on every save.

### Formatter: Biome (formatter only)
One fast Rust binary. **Pros**: speed. **Cons**: two tools parse TS (Biome formats, ESLint lints) with separate configs, and its Tailwind sorting is a lint rule rather than a formatter plugin.

### Hooks: lefthook
One dev dependency. Its config has `{staged_files}` and `stage_fixed`, so no lint-staged is needed, and its postinstall skips hook install when `CI` is set. **Cons**: less familiar than husky; YAML config.

### Hooks: husky + lint-staged
The most common pair. **Pros**: widely known, lint-staged stashes partial changes. **Cons**: two packages plus a `prepare` script.

### Advisories: wait for drizzle-kit 1.0 vs override esbuild vs adopt the rc
Overriding `esbuild` under the deprecated `@esbuild-kit` packages makes audit clean now, but the combination is untested and could break `db:generate` without any error. Adopting the 1.0 rc fixes the advisories, but puts a prerelease and a new migrations folder format into the tool every production build depends on. Waiting keeps the risk at a dev only CORS issue on a dev server nobody runs for `drizzle-kit`.

## Decision

**Chosen option**: Prettier + `@ianvs/prettier-plugin-sort-imports` (import groups) + `prettier-plugin-tailwindcss`, run by lefthook on commit and by `format:check` in the existing CI job; `next` and `eslint-config-next` pinned together at 16.5.1 with a shared Dependabot group; `npm audit --audit-level=high` in CI with the moderate `drizzle-kit` advisories documented; a new developer README. It ships as two PRs: PR A adds Prettier and reformats the codebase, nothing else; PR B adds everything else.

Agent Skills and MCP servers for Prettier and lefthook were searched for and declined (no official skill exists; `@prettier/mcp` is 0.0.1 and unverified).

## Rationale

The required checks are fixed by the ruleset and PRs are squash merged, so enforcement has to live in the existing CI job. A local hook speeds things up but can be skipped, so CI is the actual gate and the hook just saves a round trip. Import ordering belongs in the formatter, not the editor, so the hook, CI and every editor agree. The grouping sorter wins over TypeScript's Organize Imports because the owner wants packages before `@/` aliases, which path text sorting cannot give, and because a format step should never delete code. Prettier wins because it matches the code as it is and needs no ESLint changes: `eslint-config-next` carries no stylistic rules, so `eslint-config-prettier` is not needed. lefthook wins over husky + lint-staged on the dependency count and on skipping CI and Vercel installs without extra setup. Its weak spot is partial staging, which AC-4 pins down and the build has to prove; if it fails, lefthook calls `lint-staged` (which stashes unstaged changes) instead of running the two commands itself. Squash merging folds every branch commit into one, so the reformat gets its own PR, or blame could not skip it without also skipping real changes.

Gating at `high` lets the four documented, dev only moderates through while still catching anything serious. It also avoids an allowlist script that someone has to maintain. Pinning both Next packages exactly, putting them in one Dependabot group and adding a test closes the drift three ways. Each one covers a gap the others leave.

## Feature design

**Data model sketch**: none (no schema or database change).

**Files and surface**:

| Artifact | What it holds |
|---|---|
| `package.json` scripts | `format`: `prettier --write .` · `format:check`: `prettier --check .` |
| `package.json` devDependencies | `prettier`, `@ianvs/prettier-plugin-sort-imports` and `prettier-plugin-tailwindcss` exact (formatter output can change between minors; a Dependabot bump that changes output fails `format:check`, and the fix in that PR is `npm run format`); `lefthook` caret; `next` and `eslint-config-next` exact, same version |
| `.prettierrc.json` | `plugins`: `@ianvs/prettier-plugin-sort-imports` then `prettier-plugin-tailwindcss` (the Tailwind plugin must be last); `importOrder`: `<BUILTIN_MODULES>`, `<THIRD_PARTY_MODULES>`, `^@/(.*)$`, `^[.]` (no `""` separators, so no blank lines); `importOrderTypeScriptVersion`: `5.0.0` (a fixed floor that turns on inline `type` imports; a TypeScript bump changes nothing); `tailwindStylesheet`: `./src/app/globals.css`; defaults otherwise |
| `.prettierignore` | `*.md`, `drizzle/`, `package.json`, `package-lock.json`, `next-env.d.ts`, `.next/`, `.vercel/`, `.neon/`, `.claude/`, `.agents/`, `skills-lock.json`, `*.tsbuildinfo`, `docs/reviews/`. Confirm with `git ls-files` that nothing else generated or tool owned is covered; `.gitignore`d paths are skipped by Prettier 3 by default. Everything else covered is reformatted, including `.github/**/*.yml`, `tsconfig.json`, `vercel.json` and `.mcp.json` |
| `lefthook.yml` | `pre-commit` with `piped: true` (ordered, stops on failure): `1-eslint`: `eslint --fix --no-warn-ignored {staged_files}`, glob `*.{ts,tsx,js,mjs,mts}`; `2-prettier`: `prettier --write --ignore-unknown {staged_files}`; both `stage_fixed: true`. ESLint runs first so Prettier has the last word on formatting. Hooks install through lefthook's own postinstall, which skips when `CI` is set |
| `.github/workflows/ci.yml` (job `check`) | After Install: `Format check` (`npm run format:check`) and `Audit` (`npm audit --audit-level=high`), before Lint. Update the header comment |
| `.github/dependabot.yml` | New first group `next` with patterns `next`, `eslint-config-next`, any dependency type, `update-types: [minor, patch]`, placed before `dev-dependencies` so it claims both (Dependabot assigns each update to the first matching group). If `eslint-config-next` is published after `next`, the group PR carries one package, the AC-6 test fails it on purpose, and it waits for the next run |
| `.git-blame-ignore-revs` | PR A's squash commit hash with a comment line (added in PR B) |
| `.editorconfig` | utf-8, LF, 2 space indent, final newline, trim trailing whitespace (not for `*.md`) |
| `.vscode/settings.json` | default formatter `esbenp.prettier-vscode`, repeated under `[javascript]`, `[typescript]`, `[typescriptreact]`, `[json]`, `[jsonc]`, `[css]`, `[yaml]` (a user level language setting beats a workspace general one); `editor.formatOnSave`; `editor.codeActionsOnSave`: `source.fixAll.eslint: explicit`, `source.organizeImports: never`, `source.sortImports: never`, repeated inside `[javascript]`, `[javascriptreact]`, `[typescript]` and `[typescriptreact]` so a user level language block cannot turn Organize Imports back on; `[javascriptreact]` also gets the Prettier formatter |
| `.vscode/extensions.json` | `esbenp.prettier-vscode`, `dbaeumer.vscode-eslint`, `bradlc.vscode-tailwindcss`, `editorconfig.editorconfig` |
| `.nvmrc` | `24` |
| `docs/security/advisories.md` | One row per advisory (AC-9) |
| `README.md` | Rewritten per AC-10 |
| `tests/import-order.test.ts` | Runs `prettier.format` with the repo's `.prettierrc.json` on an inline fixture and asserts the AC-13 output: the four groups, `node:` paths, `../` before `./`, a merged type and value import from one module, a side effect wall, and that no import is dropped |
| `tests/tooling-config.test.ts` | Asserts AC-6 from parsed `package.json`; AC-7 by text matching on `dependabot.yml` (the `next` group appears before `dev-dependencies` and names both packages; no YAML parser, like `tests/preview-db-cleanup.test.ts`); and that `ci.yml` runs `format:check` and `npm audit --audit-level=high` |

**Value sourcing**:

| Action | Value | Source |
|---|---|---|
| Next alignment | target version | the newest 16.5.x published for both `next` and `eslint-config-next` at build time (16.5.1 on 2026-12-10); never a 16.6 or later, which is a normal Dependabot update |
| Next alignment | breaking changes to handle | the 16.5 upgrade notes in `node_modules/next/dist/docs/` (per `AGENTS.md`), read before upgrading |
| Advisory log | GHSA id, title, severity, path | `npm audit --json` on the branch at build time (`vulnerabilities[*].via[]` objects carry the GHSA url, title and severity) |
| Advisory log | reason accepted | this spec's Context (dev only, `drizzle-kit` not in runtime or `db:migrate`) |
| README | variable names and purposes | `.env.example` (names only) and `AGENTS.md` Environment section; agents cannot read `.env*`, so the owner checks the list by hand |
| README | DB branch steps | `docs/deployment.md` (Neon dev project and branches) and `AGENTS.md` Commands; link rather than restate the console steps |
| Blame ignore | commit hash | PR A's squash commit on `main`, read with `git log` when PR B is built |

**Key invariants**:
- Formatting enforcement never adds or renames a required CI check.
- Nothing in `npm ci` writes to `.git` when `CI` is set.
- `next` and `eslint-config-next` are always equal and exact.
- No advisory at `high` or above is ever accepted by documentation alone; only moderates or lower go in the log. When the gate goes red on a high with no released fix, respond in this order: bump or replace the package, add an npm `overrides` entry, and only as a last resort a PR that switches the gate to `--omit=dev`, records why in the log, and is reverted once a fix ships.
- PR A changes formatting only (Prettier output plus its config), so lint, typecheck and tests must pass unchanged on it.

**Security model**: no auth or data surface. The audit gate covers the whole dependency tree. Hooks run local commands only and never read `.env*`. The README names variables but never shows values, in line with the secret handling rules.

**Configuration required**: none (no new env vars or secrets).

**Critical test scenarios**:
- `format:check` passes on the branch and fails after unformatting one file, verifies **AC-1**, **AC-2**, **AC-3**
- A TSX file with Tailwind classes out of order is changed by `npm run format` (proves the plugin found `globals.css`), verifies **AC-1**
- A file with imports scrambled across all four groups comes out as built ins, packages, `@/`, relative; and for every reformatted file the set of `from "..."` and side effect imports is the same as on `main`, verifies **AC-13**
- In VS Code with a user level setting that turns `source.organizeImports` on (globally and inside `[typescript]`), swapping two imports in `src/app/page.tsx` and saving restores the `format:check` order, verifies **AC-11**, **AC-13**
- `tests/import-order.test.ts` passes, and fails if the `importOrder` setting is removed, verifies **AC-13**
- Commit with one file partly staged: the staged hunk is fixed and committed, the unstaged hunk is still unstaged afterwards. If this fails, switch the hook to `lint-staged` and run it again, verifies **AC-4**
- `git blame --ignore-revs-file .git-blame-ignore-revs` on a reformatted file shows pre reformat commits, verifies **AC-12**
- `CI=1 npm ci` in a fresh clone leaves `.git/hooks` without lefthook hooks and exits 0; the Vercel preview build of the PR succeeds, verifies **AC-5**
- `tests/tooling-config.test.ts` fails when `eslint-config-next` is set to a different or caret version, verifies **AC-6**, **AC-7**
- `npm audit --audit-level=high` exits 0 on the branch, verifies **AC-8**
- The builder follows the README in a fresh clone (with the owner's own `.env.local`, filled by hand) up to `npm run dev` serving the home page and `npm run test` passing; `/check verify` confirms every topic AC-10 lists is present, verifies **AC-10**

## Build plan

Two PRs, each one green end to end through the protected `main` flow. PR A must be squash merged before PR B is built, because PR B records PR A's commit hash.

**PR A** (branch `style/prettier-format`, title `style(tooling): format the codebase with prettier`): formatting only.

1. Add exact `prettier`, `@ianvs/prettier-plugin-sort-imports` and `prettier-plugin-tailwindcss`, `.prettierrc.json`, `.prettierignore` and the `format` / `format:check` scripts, satisfies **AC-1**, **AC-13**
2. Run `npm run format` across the repo; confirm lint, typecheck, unit tests and build pass unchanged, and prove the Tailwind sort and import group scenarios, satisfies **AC-1**, **AC-2**, **AC-13**

**PR B** (branch `build/developer-tooling`, title `build(tooling): add commit hooks, align next, gate audits and rewrite the readme`), on top of the merged PR A:

3. Upgrade `next` and `eslint-config-next` to the same exact newest 16.5.x after reading the bundled upgrade notes; run lint, typecheck, unit tests, DB tests and build. Add the `next` Dependabot group and `tests/tooling-config.test.ts` (version and group asserts), satisfies **AC-6**, **AC-7**
4. Add the `Format check` and `Audit` steps to the CI `check` job, extend the test to assert them, and write `docs/security/advisories.md` from `npm audit --json`, satisfies **AC-3**, **AC-8**, **AC-9**
5. Add `lefthook` and `lefthook.yml`, then make the remaining commits with the hook active; prove the partial staging and `CI=1` scenarios by hand, satisfies **AC-4**, **AC-5**
6. Add `tests/import-order.test.ts` (fixture per AC-13), satisfies **AC-13**. Add `.editorconfig`, `.vscode/settings.json`, `.vscode/extensions.json`, `.nvmrc`, and `.git-blame-ignore-revs` with PR A's squash commit, satisfies **AC-11**, **AC-12**, **AC-13**
7. Rewrite `README.md`, including the one line `git config blame.ignoreRevsFile .git-blame-ignore-revs` setup and a note that format on save uses the repo's own Prettier, so run `npm ci` first, satisfies **AC-10**

## Consequences

**Positive**:
- Style disappears from review; agents and people produce the same formatting.
- Lint rules always match the framework release.
- A new high severity advisory can no longer merge unnoticed.

**Negative / tradeoffs**:
- Two trips through the protected `main` flow instead of one, and PR B waits on PR A.
- The audit gate reads live registry data, so a new high advisory in any dependency turns the required check red on every PR, Dependabot's included, until someone responds (Key invariants gives the order).
- In this repo a save no longer deletes unused imports. ESLint's `no-unused-vars` still reports them, but only as a warning, so CI does not fail on one.
- Every commit pays about a second for the hook; anyone can skip it with `--no-verify`, which CI then catches.
- `npm audit` in CI calls the npm registry; a registry outage fails the job until a rerun.
- A Prettier bump that changes output fails its own Dependabot PR until someone runs `npm run format` in it.
- The 4 moderate advisories stay until `drizzle-kit` 1.0 is stable, and the log has to be kept current by hand.
- Exact pins mean `next` patch fixes arrive only through Dependabot PRs, never from a fresh install.

**Neutral**:
- `package.json` and `package-lock.json` stay in npm's own format, so Dependabot PRs never fail `format:check`.
- Every open branch will conflict on formatting once this merges; rebase and run `npm run format`.

## Follow-up

- [ ] Move to `drizzle-kit` 1.0 once it is stable (its own spec: migrations folder format change), then clear `docs/security/advisories.md`
- [ ] Consider a PR title check for Conventional Commits (a regex step in the existing CI job) as its own small change
- [ ] `/sync`: add `format`, `format:check`, lefthook, the audit gate and the advisory log to `AGENTS.md` Commands, and record the declined Prettier and lefthook skills and `@prettier/mcp` in its `## Agent skills` section
