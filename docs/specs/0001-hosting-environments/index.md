# 0001. Host on Vercel with a separate production database and a database branch per preview

**Date**: 2026-12-09
**Status**: In Progress

## Summary

The store will run on Vercel. Merging to `main` deploys production at `https://atelier-store.gligadumitru.com`, and every pull request gets a private preview with its own copy of the dev database. Production gets its own Neon project and its own Stripe sandbox, so nothing a preview or a developer does can touch it, and no production secret is reused anywhere else. Database migrations run inside the build, so a new schema is in place before new code takes traffic, and every migration must work with the code that is already live.

## Rationale

Reasoning, options and references: see [rationale.md](rationale.md).

## Requirements

**User stories**:
- As the owner, I want a merge to `main` to deploy production on its own, so shipping is one squash merge.
- As the owner, I want every PR to have a working preview (sign in, cart, checkout, and webhooks when I ask for them) on a throwaway database, so I can try a change without risking real data.
- As the owner, I want production isolated (database, Stripe, secrets), so a mistake in dev or preview can never reach customers, and going live later is a key swap rather than a rebuild.

**Acceptance criteria**:
- **AC-1**: Merging a PR to `main` deploys production to `https://atelier-store.gligadumitru.com`. Its functions run in `fra1`, and it connects only to the production Neon project.
- **AC-2**: Every PR gets a preview on its Vercel branch address. Its `DATABASE_URL` points at a Neon branch `preview/<git-branch>` in the **dev** project, copied from dev `main`. A preview can never reach the production project.
- **AC-3**: Every build runs the migration against its own environment's database before `next build`. A failed migration fails the build, and the deployment already live keeps serving. Two migrations against one database never run at the same time (advisory lock), and a migration refuses to run when the database host is not the one it was told to expect.
- **AC-4**: On a preview, sign in, sign up, sign out and the Stripe success and cancel redirects work from the preview's **branch address**. Opening a deployment's own address is not supported. Production accepts only its configured custom domain.
- **AC-5**: Startup stays strict. An explicitly set `BETTER_AUTH_URL`/`NEXT_PUBLIC_APP_URL` always wins. Only when `VERCEL_ENV` is `preview` and neither is set is the address derived from `VERCEL_BRANCH_URL`. A preview without `VERCEL_BRANCH_URL`, or any other environment with nothing set, still throws. A production deploy never falls back to a `vercel.app` address.
- **AC-6**: Production has its own Stripe sandbox, its own restricted key (`rk_test_…`) and its own webhook endpoint at `https://atelier-store.gligadumitru.com/api/stripe/webhook`. That endpoint is on API version `2026-11-18.endive` (equal to the version pinned in `src/lib/stripe.ts`) and subscribed to exactly the four handled event types. A test card purchase on production ends `paid`.
- **AC-7**: No secret value is shared between production and any other environment. Every production variable is scoped to Production only and stored as Vercel **Secret** type (it can't be read back after saving). No secret is committed.
- **AC-8**: With `stripe listen` forwarding to a preview (protection bypass header included), a test purchase on that preview ends `paid`. Events for orders that are not in that preview's database are acknowledged and ignored (no retry storm).
- **AC-9**: A preview's Neon branch is deleted when its PR closes or merges, or when its Git branch is deleted. A daily sweep deletes any `preview/*` branch whose Git branch no longer exists. Dependabot branches get no preview deploy and no Neon branch.
- **AC-10**: Previews require Vercel Authentication, and automation gets in only through the protection bypass secret. Production is public.
- **AC-11**: A deployment runbook in the repo covers: first time setup, seeding production, granting the first admin, each environment's variables (names only), the preview webhook command, rollback, adding the domain, and the switch from sandbox to live Stripe keys.

## Decision

**Chosen option**: Option 1: Vercel (Hobby) with Git deploys, the Neon managed integration for previews, and a separate Neon project for production.

Vercel builds and deploys from GitHub. Previews get per branch Neon databases from the dev project, production uses a separate Neon project and Stripe sandbox, and migrations run in the build command.

**Implementation skills**: `neon-postgres` (`neondatabase/agent-skills`, `.claude/skills/neon-postgres/`) · `better-auth-security-best-practices` (`better-auth/skills`, `.claude/skills/better-auth-security-best-practices/`)

## Proposed stack

| Layer | Choice | Reason |
|---|---|---|
| Hosting | Vercel, Hobby plan, Git integration on this repo, production branch `main` | First class support for `cacheComponents` and partial prerendering, a preview per PR, and instant rollback, with no pipeline to maintain. |
| Function region | `fra1` (Frankfurt), set in `vercel.json` | Same city as Neon `aws-eu-central-1`. Every page makes several database round trips. |
| Node version | 24.x in Vercel project settings | Matches CI (`node-version: 24`), so the build that passes CI is the build that ships. |
| Deploy config | `vercel.json`: `regions`, `buildCommand`, `ignoreCommand` (skip `dependabot/*` branches) | Plain JSON that Vercel reads directly, with no new dependency. Dependabot is checked by CI and would otherwise use up preview branch slots. |
| Production database | New Neon project `atelier-store-prod`, `aws-eu-central-1`, Postgres 18, free plan | Its own credentials, branch limit and restore window. It shares nothing with dev data. |
| Preview databases | Neon managed Vercel integration, linked to the **dev** project, "create database branch for deployment" on **Preview only** | Creates `preview/<git-branch>` from dev `main` (the default branch) and injects its URLs into that preview. |
| Preview branch cleanup | GitHub Action `preview-db-cleanup.yml` on `pull_request: closed`, on `delete` (branch), and on a daily `schedule` sweep. It finds the branch by name through the Neon API, then deletes it by id | Frees the slot right away, and the sweep catches branches pushed without a PR. The free plan caps the project at 10 branches. |
| Migrations | `buildCommand: npm run db:migrate && npm run build`. `db:migrate` becomes `tsx src/db/migrate.ts`, a small wrapper around Drizzle's migrator | The schema is in place before the deployment can take traffic, and a failure aborts the deploy. |
| Migration wrapper (`src/db/migrate.ts`) | Connects with `DATABASE_URL_UNPOOLED ?? DATABASE_URL` on one `neon-serverless` Client (one connection). Prints the host. If `MIGRATE_EXPECT_HOST` is set and differs from the host, refuses before connecting. Opens a transaction, runs `set local lock_timeout = '5min'`, takes `pg_advisory_xact_lock(731204001)`, then runs `set local lock_timeout = '10s'` and `migrate()` from `drizzle-orm/neon-serverless/migrator` against `./drizzle` on that same connection. A lock timeout (SQLSTATE `55P03`) is reported as "waited for another migration or a table lock; redeploy". The WebSocket comes from Node 22+'s built in `WebSocket`, as in `src/db/tx.ts`; there is no connect retry, so a failed connect fails the build and you redeploy. Drizzle's own COMMIT or ROLLBACK ends the transaction, which releases the lock. Reads `.env.local`/`.env` only when no database URL is in the environment | One guarded path for CI, Vercel and manual runs: no concurrent migrations, and no "migrated dev while meaning prod". The lock is transaction scoped so it also holds through Neon's pooler, which CI uses: a session lock (`pg_advisory_lock` then unlock) can land on different server connections there and stay stuck. `drizzle.config.ts` stays for `db:generate` and Studio only. |
| Stripe, production | New Stripe **sandbox** "atelier prod": restricted key plus a Dashboard webhook endpoint | Isolated from dev events and keys. Going live later swaps two values. |
| Stripe, previews | Existing dev sandbox. A preview restricted key separate from your local key. Webhooks via `stripe listen --forward-to … -H "x-vercel-protection-bypass: …"` on demand | No endpoint per PR to create or clean up. Feature 6's smoke test uses the same command. |
| Preview access | Vercel Authentication (Standard protection) plus Protection Bypass for Automation | Previews stay private, and CI and `stripe listen` get in with a header. |
| Production domain | `atelier-store.gligadumitru.com`, added in the project's Domains settings (Vercel DNS already serves `gligadumitru.com`) | Same pattern as `jovra.gligadumitru.com`. Vercel issues the HTTPS certificate. |
| CI database | Unchanged: the `ci` branch of the dev project via the `DATABASE_URL` repository secret | CI already migrates, seeds and tests against it. Vercel builds are separate. |

### Environment variables

Names only. Values are set by hand in Vercel (`vercel env add` or the dashboard). Agents never read or write `.env*`. "Build" means the value must exist while `next build` runs (`src/db/index.ts` and `src/lib/auth.ts` throw at import, and the build prerenders catalogue pages from the database).

| Variable | Needed at | Production | Preview | Local dev |
|---|---|---|---|---|
| `DATABASE_URL` | build + runtime | prod project, pooled · Secret | injected per branch by the Neon integration | `.env.local` (dev `main`) |
| `DATABASE_URL_UNPOOLED` | build (migrate) | prod project, direct · Secret | injected by the Neon integration | optional |
| `BETTER_AUTH_SECRET` | build + runtime | new 32 byte value, prod only · Secret | new 32 byte value, previews only · Secret | your local value |
| `BETTER_AUTH_URL` | build + runtime | `https://atelier-store.gligadumitru.com` | **not set** (derived, see below) | `http://localhost:3000` |
| `NEXT_PUBLIC_APP_URL` | build (inlined) | `https://atelier-store.gligadumitru.com` | **not set** (derived at build) | `http://localhost:3000` |
| `MIGRATE_EXPECT_HOST` | build (migrate) | the prod project's direct host (no `-pooler`), so production must also set `DATABASE_URL_UNPOOLED`; without it the guard sees the pooled host and refuses, which is the safe outcome | not set | not set |
| `STRIPE_SECRET_KEY` | runtime | prod sandbox `rk_test_…` · Secret | dev sandbox `rk_test_…`, preview only key · Secret | your local dev key |
| `STRIPE_WEBHOOK_SECRET` | runtime | prod sandbox endpoint `whsec_…` · Secret | the dev sandbox `stripe listen` secret · Secret | the same `stripe listen` secret |
| `VERCEL_ENV`, `VERCEL_BRANCH_URL`, `VERCEL_AUTOMATION_BYPASS_SECRET` | build + runtime | system (Vercel) | system (Vercel) | unset |

The Neon integration must inject only into **Preview**. If its settings also write Production or Development variables, turn those off. Before the first merge, check that Production's `DATABASE_URL` host is the prod project's, and that the dev project's default branch is `main`.

Manual runs against production (first migrate, seed, `auth:set-role`) pass every variable inline, for example `DATABASE_URL=… DATABASE_URL_UNPOOLED=… MIGRATE_EXPECT_HOST=… npm run db:migrate`. Production values never go into any `.env*` file.

GitHub (Actions) adds the secret `NEON_API_KEY` (a key scoped to the dev project if Neon offers one) and the variable `NEON_DEV_PROJECT_ID`. Existing `DATABASE_URL` and `CLAUDE_CODE_OAUTH_TOKEN` are unchanged.

### Preview address derivation

One pure helper decides the site address: `resolveAppUrl(env)` in `src/lib/app-url.ts`. It has no `@/` imports, so `next.config.ts` can import it by relative path, and `src/lib/origin.ts` uses it too.

- Returns `env.BETTER_AUTH_URL ?? env.NEXT_PUBLIC_APP_URL` when either is set (an explicit value always wins).
- Otherwise, when `env.VERCEL_ENV === "preview"` and `env.VERCEL_BRANCH_URL` is set, returns `https://${VERCEL_BRANCH_URL}`.
- Otherwise returns `undefined`, so `auth.ts` and `appOrigin()` keep throwing (including a preview with no branch address, such as a CLI deploy).
- `next.config.ts` sets `env.NEXT_PUBLIC_APP_URL` to `resolveAppUrl(process.env)` when it is unset and the result is defined. The browser bundle, `auth-client.ts` and the server therefore all use the branch address. `trustedOrigins` in `auth.ts` is unchanged.
- Values come from Vercel system variables (operator configuration), never from request headers.

**Value sourcing**:

| Action | Value | Source |
|---|---|---|
| Better Auth `baseURL`, `appOrigin()` (Stripe redirects, JSON-LD) on production | site origin | `BETTER_AUTH_URL` (Production variable) |
| same, on a preview | site origin | `resolveAppUrl`: `https://` + `VERCEL_BRANCH_URL` (system, build and runtime) |
| `authClient` base URL | browser origin | `NEXT_PUBLIC_APP_URL`, inlined at build (Production variable, or `resolveAppUrl` in `next.config.ts` on previews) |
| Preview database | connection string | Neon integration, per deployment |
| Migration target | connection string | `DATABASE_URL_UNPOOLED`, else `DATABASE_URL`, of the building environment |
| Migration host guard | expected host | `MIGRATE_EXPECT_HOST` (Production variable, or inline on a manual run) |
| Migration lock | lock key | `731204001`, the constant `MIGRATION_LOCK_KEY` in `src/db/migrate.ts`; no other code may take an advisory lock on this key |
| Migration lock | how long a build waits for it | `set local lock_timeout = '5min'` before the advisory lock, a constant in `src/db/migrate.ts` |
| Migration statements | how long a statement waits on a table lock | `set local lock_timeout = '10s'` after the advisory lock is held, a constant in `src/db/migrate.ts`, so live traffic never queues behind a migration for long |
| Prod webhook API version | version string | the `apiVersion` pinned in `src/lib/stripe.ts` (`2026-11-18.endive` today) |
| Branch to delete on PR close / branch delete | Neon branch name | the integration's naming for the Git branch (`preview/<branch>`, confirmed in step 3), from `github.head_ref` or `github.event.ref` via `env:` |
| Branches to sweep | Neon branch ids | Neon API list of `preview/*` branches, minus those whose Git branch still exists (`git ls-remote --heads`) |
| Bypass header value for `stripe listen` and the smoke test | secret | `VERCEL_AUTOMATION_BYPASS_SECRET`, copied from project settings, stored as a GitHub secret only when feature 6 needs it |

**Key invariants**:
- Production never connects to the dev Neon project, and no preview or local process holds a production connection string (except a one time seed or role command run by you).
- Migrations are **expand then contract**. A migration must work with the code that is live while it runs: add a nullable column or table first, and drop or rename only in a later PR once no deployed code uses it. Reason: the migration runs during the build, while the old deployment still serves, and Vercel's instant rollback restores code, never schema.
- Never hand edit an applied migration (the existing rule). Never `db:push` against prod.
- Unmerged migrations are applied only to a throwaway Neon branch, never to dev `main`. Reason: Drizzle compares only against the latest applied migration's timestamp, so an unmerged migration on dev `main` would make previews (and anything branched from it) silently skip an older PR migration.
- Every migration goes through `src/db/migrate.ts`: one lock, one host guard, no direct `drizzle-kit migrate`.
- The site origin is always configuration, never request data.

**Security model**:
- Production: public storefront. Admin is protected by `requireAdmin` as today. Secrets are Vercel Secret type and visible to no one after saving.
- Previews: Vercel Authentication (only members of your Vercel team). Bypass only by the automation secret header. Fork PRs need your approval before they deploy (Vercel's default fork protection; keep it on).
- `NEON_API_KEY` is used only in the cleanup workflow. Its permissions are `contents: read`. Branch names reach the shell only through `env:` and quoted (never `${{ }}` inside `run:`), and the `pull_request` job skips when `github.event.pull_request.head.repo.full_name != github.repository`.
- PCI scope stays with Stripe Checkout. No card data touches any environment.

**Critical test scenarios**:
- Unit (`tests/app-url.test.ts`): `resolveAppUrl` with an explicit value (wins everywhere), a preview with only `VERCEL_BRANCH_URL` (derived), a preview with no branch address (`undefined`), and production with nothing set (`undefined`). Verifies **AC-4**, **AC-5**.
- Unit (`tests/migrate.test.ts`, with the database call mocked): a host mismatch with `MIGRATE_EXPECT_HOST` refuses before connecting to migrate; a normal run sends `begin`, the 5 minute timeout, `pg_advisory_xact_lock`, then the 10 second timeout before `migrate()`, on one connection; a failed migration rolls back and disconnects; a `55P03` error gets the redeploy message. Verifies **AC-3**.
- DB (`tests/migrate.db.test.ts`, `RUN_DB_TESTS=1`, through the pooled `DATABASE_URL` CI uses): while another connection holds `pg_advisory_xact_lock(731204001)` in an open transaction, `runMigrations` waits, and finishes once that transaction ends; after a run, `pg_try_advisory_lock(731204001)` from a new connection succeeds, and the migrations table has a row for the latest migration. This is the guard on Drizzle's single COMMIT ending the wrapper's transaction, and it runs on every Dependabot `drizzle-orm` bump. Verifies **AC-3**.
- PR opened: the preview builds, migrates `preview/<branch>`, serves the catalogue, and sign in works on the branch address. Opening it signed out of Vercel shows the Vercel login. Verifies **AC-2**, **AC-3**, **AC-4**, **AC-10**.
- PR with a deliberately failing migration: the preview build fails, and the Vercel deployment list still shows the earlier preview as the one serving. Verifies **AC-3**.
- Preview with `stripe listen` forwarding: a test card purchase ends `paid`. An event for a foreign order is acknowledged. Verifies **AC-8**.
- PR merged: production deploys on the custom domain, the Neon console shows connections on the prod project only, a test purchase ends `paid`, and the preview branch is gone. A branch pushed without a PR is gone after the next sweep. Verifies **AC-1**, **AC-6**, **AC-9**.
- Secret audit (by scope, since Secret values can't be read back): every production variable targets Production only, every preview secret targets Preview only, and the prod `DATABASE_URL` host belongs to the prod project. Verifies **AC-7**.

## Build plan

Tracer Bullet: first a thin thread that gets one real preview working through every layer, then production, then the hardening around it. Steps marked *(you)* are dashboard or CLI actions you take. An agent may do them through the Vercel or Neon MCP only with your go ahead, and never with secret values.

1. Make the address preview aware: `resolveAppUrl` in `src/lib/app-url.ts`, used by `configuredAppUrl` in `src/lib/origin.ts` and by `next.config.ts` (derived `NEXT_PUBLIC_APP_URL`), plus `tests/app-url.test.ts`. Satisfies **AC-4**, **AC-5**.
2. Add the migration wrapper `src/db/migrate.ts` (unpooled URL, printed host, `MIGRATE_EXPECT_HOST` guard, transaction scoped advisory lock with a lock timeout), point `db:migrate` at it, and add `tests/migrate.test.ts` plus `tests/migrate.db.test.ts` (added to CI's database test step). Both lock timeouts, the key and the `55P03` message are as in the Proposed stack row. CI keeps calling `npm run db:migrate`. Add `vercel.json` (`regions: ["fra1"]`, `buildCommand: "npm run db:migrate && npm run build"`, `ignoreCommand` that exits 0 for `dependabot/*` branches). Satisfies **AC-1**, **AC-3**, **AC-9**.
3. *(you)* Create the Vercel project from the GitHub repo (Node 24.x, Vercel Authentication on for previews, Protection Bypass for Automation generated). Confirm on Hobby that the bypass is available and that the Neon integration can be limited to Preview. Install the Neon managed integration, link it to the dev project, and turn on branch creation for **Preview only**. Add the preview variables (`BETTER_AUTH_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) as Secret. Open this PR and confirm its preview installs devDependencies (`tsx`, `drizzle-orm` migrator), migrates its branch, and lets you sign in. Record the exact Neon branch name the integration created (slashes, long names) for step 5. Satisfies **AC-2**, **AC-3**, **AC-4**, **AC-10**.
4. *(you)* Check that a preview webhook works: run `stripe listen --forward-to <branch url>/api/stripe/webhook -H "x-vercel-protection-bypass: <secret>" --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired`, buy with a test card, and see `paid`. Satisfies **AC-8**.
5. Add `.github/workflows/preview-db-cleanup.yml` with three triggers: `pull_request: [closed]` (skipping forks), `delete` (branch refs), and a daily `schedule`. The first two look up the branch by name in `NEON_DEV_PROJECT_ID` through the Neon API and delete it by id. The sweep lists `preview/*` branches and deletes those whose Git branch is gone. Branch names go through `env:`, quoted, any third party action is pinned to a commit SHA, permissions are `contents: read`, and "not found" counts as success. *(you)* add `NEON_API_KEY` and `NEON_DEV_PROJECT_ID`. Satisfies **AC-9**.
6. *(you)* Create the Neon project `atelier-store-prod` (Frankfurt, Postgres 18). From your machine, run `npm run db:migrate` then `npm run db:seed` once, passing `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and `MIGRATE_EXPECT_HOST` inline (never in `.env*`), and check the printed host. Add the Production variables in Vercel (Secret type, new `BETTER_AUTH_SECRET`, `MIGRATE_EXPECT_HOST`). Check that the Neon integration wrote no Production `DATABASE_URL`. Add `atelier-store.gligadumitru.com` in project Domains. Satisfies **AC-1**, **AC-3**, **AC-7**.
7. *(you)* Create the Stripe sandbox "atelier prod": a restricted key with the same permissions as the dev key, and a webhook endpoint at `https://atelier-store.gligadumitru.com/api/stripe/webhook` on API version `2026-11-18.endive` with exactly the four events. Store both as Production Secrets. Merge the PR, watch production deploy, sign up, run `npm run auth:set-role -- <email> admin` with the prod `DATABASE_URL` inline, and make one test card purchase that ends `paid`. Satisfies **AC-1**, **AC-6**.
8. Write `docs/deployment.md`, the runbook. It covers:
   - the environments table, first time setup, and seeding plus the first admin (inline variables, host check)
   - the preview webhook command (the shared `stripe listen` secret only works for one Stripe CLI login)
   - the throwaway branch rule for unmerged migrations
   - rollback, with the expand then contract rule
   - the secret audit by scope
   - domain changes
   - going live: Vercel Pro, then replace the prod sandbox key and webhook with live ones (webhook API version equal to `src/lib/stripe.ts`), then a real low value purchase and refund

   Satisfies **AC-11**, **AC-7**.

## Consequences

**Positive**:
- Shipping is a squash merge, and each PR is testable end to end on its own data.
- Production is isolated by project boundaries (Neon project, Stripe sandbox, Vercel environment), not by care alone.
- Going live is a documented change of two Stripe values plus the Hobby to Pro upgrade.

**Negative / tradeoffs**:
- **Hobby is for non commercial use only.** You must move to Pro before taking real money. Until then this is a demo deployment, and it must not take real payments.
- Free Neon on production: compute scales to zero (a slower first request after idle), with 6 hours of restore history and 0.25 CU. That's fine with no real users, but it's not a launch posture.
- Every migration must be backward compatible with the live code (expand then contract). Instant rollback does not undo schema.
- Previews get webhooks only while someone runs `stripe listen`. Without forwarding, a preview order stops at `processing`.
- Local dev and previews share the dev sandbox's `stripe listen` signing secret (test mode only, and never shared with production). Every listener receives every dev sandbox event, and each one ignores orders it doesn't know.
- At most about 7 PRs can have previews at once (dev project: `main`, `ci`, `verify-orders-schema` plus previews, out of 10). At the cap, the integration gives the build no `DATABASE_URL`, so the preview build fails at import (expected; close a PR or wait for the sweep).
- Previews work only on their branch address. A deployment's own address, or `atelier-store.vercel.app` for production, fails sign in (by design).
- A migration that succeeds followed by a failed `next build` leaves the schema ahead of the live code. Expand then contract makes that safe, and the next build reapplies nothing.
- The migration lock serialises concurrent builds, so a second build waits rather than failing, for up to 5 minutes; past that it fails with the redeploy message. A migration statement that waits more than 10 seconds on a table lock also fails the build; retry when traffic is quieter.
- A waiting build holds one pooler connection for up to 5 minutes.
- The wrapper relies on Postgres allowing Drizzle's BEGIN inside the transaction it already opened (a warning, not an error). A Drizzle upgrade that changes how `migrate()` opens its transaction is caught by `tests/migrate.db.test.ts` in CI, so `drizzle-orm` is not pinned.
- Statements that cannot run inside a transaction (`CREATE INDEX CONCURRENTLY`) already fail inside Drizzle's own transaction, so this adds no new limit. On Postgres 18 `ALTER TYPE … ADD VALUE` works in a transaction, but the new value can't be used until it commits, so use it in a later migration.

**Neutral**:
- Vercel runs its own build per PR alongside CI's build. They are not merged.
- Vercel builds are not a required check on `main`. The protected checks stay as they are.

## Follow-up

- [ ] Check during step 3 that the Neon managed integration is available on Vercel Hobby, and that it can be limited to Preview. If it isn't available, fall back to a GitHub Action that creates `preview/<branch>` and sets a branch scoped `DATABASE_URL` through the Vercel API (that would need a spec update).
- [ ] Before taking real payments: Vercel Pro, a paid Neon plan for prod (longer restore window, no cold starts), live Stripe keys. Cover this in the runbook's going live section.
- [ ] Feature 6 (purchase smoke test) reuses the `stripe listen` plus bypass header pattern. It stores `VERCEL_AUTOMATION_BYPASS_SECRET` as a GitHub secret then.
- [ ] Feature 2 (developer tooling): move CI and Vercel to Node 26 LTS together, and keep them on the same major.
- [ ] Feature 3 (error monitoring) should tag events with `VERCEL_ENV` and the deployment id.
- [ ] Optional: redirect `atelier-store.vercel.app` to the custom domain in `src/proxy.ts`, if the dead sign in there becomes confusing.
- [ ] `/sync` after the build: add the hosting facts (environments, the migration rule, `vercel.json`, the cleanup workflow) to `AGENTS.md`.
