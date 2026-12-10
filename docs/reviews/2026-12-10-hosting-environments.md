# Review, hosting-environments (main, PRs #36 #37 #39), 2026-12-10

**Reviewed by**: Sonnet 5.5 (author on a different model)
**Scope**: 24 files, branch-equivalent 631e971..ce9fa57 (already merged)
**Verdict**: Approve with nits

## Summary
Adds Vercel hosting config, a preview-aware site address (`resolveAppUrl`), a guarded migration wrapper (advisory lock, host guard, lock timeouts), a Neon preview-branch cleanup workflow, a runbook, and tests for each. The design follows spec 0001 closely, secrets are handled correctly (branch names only via `env:`, `contents: read`, forks and Dependabot skipped), and the riskiest piece (Drizzle's COMMIT ending the wrapper's transaction) has a real-DB test. No blockers or majors; the findings are small robustness and doc-drift items.

## Minor
### 🟡 Sweep can delete a just-created preview branch, `.github/workflows/preview-db-cleanup.yml:149-157`
**Problem**: `sweep` fetches the Git branch list first, then the Neon branch list. A branch pushed and previewed between the two calls is in Neon but not in the stale Git list, so it is treated as orphaned and deleted while its build may be running.
**Why it matters**: A rare, self-healing failure (next push recreates it), at 03:17 UTC or on manual dispatch only.
**Suggested fix**: List Neon branches first, then Git branches, so the Git list is never older than the Neon one.

### 🟡 PR close deletes the preview DB even if the Git branch survives, `.github/workflows/preview-db-cleanup.yml:34-37, 171`
**Problem**: Closing (not merging) a PR while keeping its branch deletes `preview/<branch>`; the sweep would have kept it. Reopening the PR or pushing recreates it from dev `main`, losing any state in that preview.
**Why it matters**: Matches AC-9 as written, so it is a tradeoff, not a bug. Worth stating in the runbook.
**Suggested fix**: Document it in docs/deployment.md, or skip deletion on close when the PR was not merged.

### 🟡 AGENTS.md still describes `db:migrate` as drizzle-kit, `AGENTS.md:26`
**Problem**: `db:migrate` is now `tsx src/db/migrate.ts`. AGENTS.md also has no hosting facts (environments, migration rule, `vercel.json`, cleanup workflow, `MIGRATE_EXPECT_HOST`, expand-then-contract), which spec 0001's follow-up said `/sync` would add.
**Why it matters**: AGENTS.md is the canonical context. Agents may run `drizzle-kit migrate` directly and skip the lock and host guard. The expand-then-contract rule is a key invariant that is not in the file agents read.
**Suggested fix**: Fix the line, and add a short Hosting section pointing to docs/deployment.md that states the rule.

### 🟡 Sweep, branch-delete and Dependabot-skip paths verified by reading only, `docs/specs/0001-hosting-environments/verify.md`
**Problem**: Several AC-9 steps are unchecked (branch delete as the sole remover, the sweep, the Dependabot skip, the missing-key warning). The owner accepted this.
**Why it matters**: The first scheduled run is untested live; a Neon API shape change (`pagination.next`, `creation_source`) would show only as a failed daily run.
**Suggested fix**: Trigger "Run workflow" once and tick the boxes.

## Nits
- ⚪ `docs/specs/0001-hosting-environments/index.md` (value sourcing table) says the sweep uses `git ls-remote --heads`; the workflow uses `gh api` branches. Also the spec says `resolveAppUrl` uses `??`; code uses `||` (empty counts as unset, which is better and is tested). Update the spec.
- ⚪ `src/components/sign-out-button.tsx:16-22`: if `authClient.signOut()` rejects, the button stays on "Signing out…" with no redirect. Wrap in try/finally.
- ⚪ `src/components/auth-form.tsx:51`: `window.location.assign(next)` has no eslint-disable while sign-out does; fine only because `next` is `safeNext`'d server-side. A one-line comment on that dependency exists, fine.
- ⚪ `src/db/migrate.ts:111`: after Drizzle's COMMIT the catch's `rollback` only logs a Postgres warning; the comment covers it.

## Strengths
- The migration wrapper is carefully reasoned: transaction-scoped advisory lock (safe through Neon's pooler), two distinct timeouts, host guard before connecting, no connection string in error output, and a real-DB test that guards the Drizzle upgrade risk.
- The cleanup workflow is defensive: it deletes only branches that are `preview/*`, created by Vercel, and not default or protected. It refuses to sweep on a suspect Git list, handles pagination, treats 404 as success and retries 423, and keeps untrusted names out of `${{ }}`.
- `resolveAppUrl` is pure, never reads request data, keeps production strict (no vercel.app fallback), and is wired consistently into server config, `next.config.ts` and `trustedOrigins`.
- The full-page navigation after sign in/out has a clear comment explaining the prefetched-redirect loop it fixes.

## Test coverage
Configured (vitest). Covered: `resolveAppUrl` (tests/app-url.test.ts), the migration wrapper with a mocked driver plus a DB test (tests/migrate.test.ts, tests/migrate.db.test.ts, added to CI's DB step), `vercel.json` contract including running the ignoreCommand (tests/vercel-config.test.ts), and the cleanup workflow (tests/preview-db-cleanup.test.ts, 339 lines; skimmed, not audited line by line). Not covered by unit tests: the `auth-form`/`sign-out` full-reload behavior (client UI; manual only). Test effort is proportionate to risk.
