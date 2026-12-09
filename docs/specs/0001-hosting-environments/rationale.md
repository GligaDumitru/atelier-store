# 0001. Hosting & environments: decision record

Reasoning behind [index.md](index.md). `/develop` does not need this file.

## Context

Nothing is deployed. The store is a Next.js 16 app (`cacheComponents`, partial prefetching, route handlers, server actions) on Neon Postgres in `aws-eu-central-1`. It uses Better Auth with a pinned base URL and trusted origins, and Stripe Checkout, where the webhook is the only writer of `paid` (basis: `AGENTS.md`, Checkout and Sessions sections). `main` is protected, and every change lands as a squash merged PR with green checks.

Forces:
- **No real customers yet, but built to launch.** You chose Vercel Hobby and Stripe sandboxes everywhere for now. The setup must not need rework the day real money arrives.
- **Isolation.** Today's only database (dev project, `main` branch) holds test accounts and test orders worth keeping. Previews must never reach production, and production must share no secret with anything else (scope feature 1, Done when).
- **Schema before code.** Builds prerender catalogue pages from the database, so the schema a build reads must already be migrated.
- **Better Auth origin pinning.** `src/lib/auth.ts` throws without a configured address and trusts only configured origins. Preview addresses change per branch, so a fixed value breaks previews.
- **Free plan limits.** The Neon free plan allows 10 branches per project, 3 of which are already used. Vercel Hobby limits commercial use.
- **One person operates this.** Whatever runs must be operable without a platform engineer.

## Options considered

### Option 1: Vercel with its Git integration (chosen)
Vercel builds every push, deploys `main` to production and each PR to a preview. The Neon managed integration adds a database branch per preview.

**Pros**: the Next.js 16 features this app relies on work as built; previews, rollbacks and HTTPS come free; the Neon integration covers per preview databases with no pipeline code; you already have an account and a Vercel managed domain.
**Cons**: Hobby forbids commercial use (Pro costs about $20 a month per member); you depend on one vendor; the build has no separate "migrate" stage, so migrations ride in the build command.

### Option 2: Netlify
Similar Git flow, running Next.js through its OpenNext based adapter.

**Pros**: comparable preview workflow and a generous free tier.
**Cons**: new Next.js features (`cacheComponents`, partial prefetching) land later or with caveats; Neon branching per preview is set up by hand.

### Option 3: Cloudflare Workers via OpenNext
**Pros**: cheapest at scale, global by default.
**Cons**: the Workers runtime is not full Node. `withTransaction`'s WebSocket Pool, the Stripe SDK and the cache handlers need adapter work and testing, which is the highest porting risk for no current need.

### Option 4: Self hosted container (Railway, Fly or Render)
`next start` in Docker.

**Pros**: full control, predictable pricing.
**Cons**: you build previews, CDN caching for `cacheComponents`, rollbacks and per PR databases yourself. That is too much operations work for one person.

### Sub decisions (each asked separately)

| Decision | Chosen | Runner up and why not |
|---|---|---|
| Production database | Separate Neon project | A new root branch in the dev project: production and previews would share credentials and the branch limit |
| Migration timing | In the Vercel build command | A GitHub Action that migrates then deploys with `--prebuilt`: explicit ordering, but you would take over deploys from Vercel (much more YAML) |
| Preview data | Copy of dev `main` | Empty schema plus seed: clean, but no accounts or orders to test with |
| Stripe split | Separate sandbox for production | One sandbox: shared keys and mixed events |
| Preview webhooks | `stripe listen` on demand | An endpoint per PR from a workflow: always on, but races the first deploy and adds secrets and YAML |
| Preview address | Branch address only (changed after the cross check) | Branch plus deployment address, your first pick: the browser auth client, Stripe redirects and the host only cart cookie all point at one address, so a second address can only fail across origins |
| Branch cleanup | GitHub Action on PR close, on branch delete, and a daily sweep | The integration's automatic delete: runs only on the next deploy, so slots stay taken |
| Region | `fra1` | `iad1` default: adds about 90 ms per query across the Atlantic |
| Preview protection | Vercel Authentication plus bypass | Off: test checkouts and the admin sign in page would be public |

### Settled without asking (recommendations)
- **`vercel.json` over `vercel.ts`**: two settings don't justify a new `@vercel/config` dependency. `vercel.ts` is the runner up if config grows logic.
- **A migration wrapper (`src/db/migrate.ts`) instead of `drizzle-kit migrate`** (added after the cross check): one place for a direct (unpooled) connection, a printed and guarded host, and a Postgres advisory lock. Drizzle takes no lock itself, so two quick merges would otherwise race production. The runner up is plain `drizzle-kit migrate` with a runbook warning, which relies on care (basis: Neon pooled vs direct connection guidance; mutual exclusion for schema changes).
- **The migration lock is transaction scoped** (updated during the build): the first draft took `pg_advisory_lock` and unlocked afterwards. CI only has a pooled URL, and through Neon's pooler (transaction mode) a session lock and its unlock can run on different server connections, so the lock can stay held and block every later run. The wrapper instead opens a transaction on one connection, takes `pg_advisory_xact_lock`, and lets Drizzle's `migrate()` run inside it; the transaction's end releases the lock whatever the connection path. It also puts Drizzle's read of the last applied migration under the lock, which the first draft did not. Runner up: copy Drizzle's migration loop (`readMigrationFiles`, the `drizzle.__drizzle_migrations` table) into the wrapper and run it in our own transaction. Rejected because the loop and table format would drift from Drizzle on upgrade, while the chosen way keeps calling Drizzle's public `migrate()` (basis: Postgres advisory lock semantics; PgBouncer transaction pooling and session state). A cross check by another model confirmed the mechanism and led to two separate lock timeouts (5 minutes to wait for another build, 10 seconds per migration statement so live traffic never queues long), the recorded lock key, and a database test through the pooled URL that guards the reliance on Drizzle's single COMMIT. Also considered: add `DATABASE_URL_UNPOOLED` as a CI secret and keep a session lock. Rejected because the transaction lock works with whichever URL is at hand, including manual runs with only a pooled string.
- **Throwaway branches for unmerged migrations**: Drizzle compares only the latest applied timestamp, so an unmerged migration on dev `main` makes later copies silently skip an older one. The runner up was a check in the migrate wrapper, which is harder to get right than the rule.
- **Dependabot skipped on Vercel**: CI already checks those PRs, and each one would take a preview branch slot.
- **Node 24.x on Vercel**: matches CI. Node 26 is Vercel's default, but moving would split CI from production. Revisit both together in feature 2.
- **Seeding production by hand, once**: seeds are idempotent, but running them in every production build would reapply catalogue edits made in admin. The runner up (seed in build) is rejected for that reason.
- **Separate Stripe restricted key for previews**: so a leaked preview key can be revoked without breaking your local setup.

## Rationale

Vercel wins on the force that matters most for a one person team: the app's newest Next.js features work as built, and previews, rollbacks and HTTPS are not yours to operate (basis: managed application platform over self hosting for small teams). Cloudflare and self hosting trade that away for costs and scale you don't have.

Isolation is by boundary, not by discipline. A separate Neon project and a separate Stripe sandbox mean a wrong connection string or webhook in a preview fails, rather than touching production. That also makes the eventual move to live keys a swap of two production values. Previews copy dev `main` because that's where useful test data lives, and production is no longer in that project, so no customer data can leak into a preview.

Running migrations in the build is the simplest way to get the schema in place before the code. The cost is a hard rule, expand then contract, because the old deployment serves while the migration runs, and rollback restores only code (basis: expand and contract schema migrations). Previews get webhooks through `stripe listen` because an endpoint per PR is the most brittle piece of the alternatives, and the webhook already ignores orders it doesn't know, which makes a shared sandbox safe (basis: `src/lib/checkout-webhook.ts`, the `unknown-order` outcome).

An independent cross check (a different model) found that the deployment address could never sign in, and that manual and concurrent migrations could hit the wrong database or race. Those were changed as recorded above.

Hobby is your explicit choice. It is right for a store with no real users, and it is recorded as a hard gate (move to Pro) before any real payment.

## References

**Project sources**:
- `AGENTS.md`: Checkout, Sessions and authorization, Database conventions, Secret handling
- `src/lib/origin.ts`, `src/lib/auth.ts`, `src/lib/auth-client.ts`, `drizzle.config.ts`, `.github/workflows/ci.yml`
- `src/lib/checkout-webhook.ts` (unknown order events are acknowledged)
- `docs/scope/scope.md`, feature 1 (Done when)
- Neon project `billowing-mountain-10438576`: region, free plan, branch list (read on 2026-12-09)

**Practices & standards**:
- Expand and contract (parallel change) schema migrations
- Environment isolation: separate credentials per environment, least privilege CI tokens
- Managed application platform over self hosting for small teams
- Neon pooled vs direct connections for migrations
- Vercel Hobby fair use: non commercial only (stated in Vercel's plan terms, not confirmed by the web check)

**Links** (web verified on 2026-12-09):
- Neon managed Vercel integration: https://neon.com/docs/guides/neon-managed-vercel-integration
- Vercel managed Neon integration: https://neon.com/docs/guides/vercel-managed-integration
- Vercel Hobby plan: https://vercel.com/docs/plans/hobby
- Vercel system environment variables: https://vercel.com/docs/environment-variables/system-environment-variables
- Vercel environment variables (scoping, Secret type): https://vercel.com/docs/environment-variables
- Stripe CLI `listen` (`--headers`, stable secret): https://docs.stripe.com/cli/listen
- Stripe sandboxes: https://docs.stripe.com/sandboxes
