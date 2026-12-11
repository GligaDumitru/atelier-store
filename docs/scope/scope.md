# Scope: Atelier Store

An online clothing store: shoppers browse a catalogue, buy with Stripe Checkout and see their orders, and admins manage products and stock. This pass takes it from a working local build to a store that real customers can buy from safely.

**Build approach:** Tracer Bullet (each fix ships end to end, code, tests and docs, as one PR through the protected `main` flow).
**Workflow:** GA (after `/develop`: `/check verify`, `/test`, a fresh `/check review`, then `/document`). This is the default level of process for every feature. `/architect` is the recommended first stop when a feature needs a real decision, but you can skip it when you already know how to build it. Any feature can carry its own tag (for example `· Beta`) to do more or less.

_These are recommendations to keep your build orderly, not requirements. Skip anything that does not fit: if you already know how to build a feature, use `/develop` and skip `/architect`. You decide when a feature is `done`._

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| A | Catalogue & storefront | Existing | existing |
| B | Accounts & roles | Existing | existing |
| C | Cart | Existing | existing |
| D | Checkout & payment webhook | Existing | existing |
| E | Order history | Existing | existing |
| F | Admin products | Existing | existing |
| G | Admin stock | Existing | existing |
| H | CI, review & branch protection | Existing | existing |
| 1 | Hosting & environments | Foundation | done |
| 2 | Developer tooling & dependency upkeep | Foundation | done |
| 3 | Error pages & monitoring | Foundation | done |
| 4 | Missed checkout sweep | Slice 1 | in-progress |
| 5 | Admin orders & fulfilment | Slice 1 | planned |
| 6 | Purchase smoke test | Slice 1 | planned |
| 7 | Review resolution & refunds | Slice 2 | planned |
| 8 | Security headers & CSP | Slice 2 | planned |
| 9 | Sitemap & robots | Slice 2 | done |
| 10 | Admin categories | Slice 3 | planned |
| 11 | Performance baseline | Slice 3 | planned |
| 12 | Codebase cleanup pass | Slice 1 | in-progress |
| 13 | Abuse limits for checkout and search | Slice 1 | planned |
| 14 | Checkout reporting and session fixes | Slice 2 | done |
| 15 | Auth and Stripe best practice review | Slice 2 | planned |

## Already built

### A. Catalogue & storefront · existing
Home, department and category pages, new arrivals, search with facets, product pages with structured data, all on cached catalogue reads. code in `src/app/`, `src/lib/catalogue.ts`

### B. Accounts & roles · existing
Email and password sign up, sign in and sign out, `/account`, customer and admin roles set only from the command line. code in `src/lib/auth.ts`, `src/lib/session.ts`

### C. Cart · existing
Cookie backed bag, checked against fresh prices and stock on every read. code in `src/lib/cart*.ts`, `src/app/cart/`

### D. Checkout & payment webhook · existing
Stock reserved in one transaction, Stripe Checkout, and the webhook as the only writer of `paid`. code in `src/lib/checkout*.ts`, `src/app/checkout/`, `src/app/api/stripe/webhook/`

### E. Order history · existing
Paginated order list and order detail, scoped to the owner. code in `src/app/account/orders/`, `src/lib/orders*.ts`

### F. Admin products · existing
Create and edit products with validation and edit conflict checks. code in `src/app/admin/products/`, `src/lib/admin*.ts`

### G. Admin stock · existing
Set and adjust stock with a movement log, reserved and expired hold counts. code in `src/app/admin/stock/`

### H. CI, review & branch protection · existing
Lint, typecheck, unit and DB tests, CodeQL, Claude review, Dependabot, and a protected `main`. code in `.github/`

## Foundations

### 1. Hosting & environments · done
Nothing is deployed yet, and the repo has no deploy config. Decide where the store runs and set up production plus a preview for each PR, each with its own database branch and secrets.
**Done when:** merging to `main` deploys production; each PR gets a preview on a non production database; migrations run before new code takes traffic; production has its own Stripe sandbox key and webhook endpoint (on the pinned API version), with live keys a documented swap; no secret is shared between environments.
spec: [0001](../specs/0001-hosting-environments/index.md) · code in `src/lib/app-url.ts`, `src/db/migrate.ts`, `vercel.json`, `.github/workflows/preview-db-cleanup.yml`, `docs/deployment.md`
- [x] Design it (spec): `/architect hosting & environments`
- [x] Build it: `/develop hosting & environments`
  - [x] Preview aware site address and the guarded, locked migration wrapper, plus `vercel.json` (AC-1, AC-3, AC-4, AC-5)
  - [x] Vercel project, Neon preview integration and a working preview, with webhooks via `stripe listen` (AC-2, AC-3, AC-4, AC-8, AC-10)
  - [x] Preview branch cleanup workflow: PR close, branch delete, daily sweep (AC-9)
  - [x] Production: Neon prod project, Stripe prod sandbox, domain, first deploy and test purchase (AC-1, AC-6, AC-7)
  - [x] Deployment runbook `docs/deployment.md` (AC-7, AC-11)
- [x] Verify it: `/check verify hosting & environments`
- [x] Test it: `/test hosting & environments`
- [x] Review it (fresh model): `/check review hosting & environments`
- [x] Document it: `/document hosting & environments`

### 2. Developer tooling & dependency upkeep · done · Beta
Small things that slow you down or will bite later: no formatter or commit hooks, `eslint-config-next` (16.5.0) ahead of `next` (16.4.5), 4 moderate dev only advisories through `drizzle-kit`'s old `esbuild`, and a README that is still the create-next-app boilerplate.
**Done when:** one formatter runs in CI and on commit; `next` and `eslint-config-next` are on the same version; `npm audit` is clean or each remaining advisory is written down with a reason; the README explains local setup, env vars, the database branch and the test commands.
spec: [0002](../specs/0002-developer-tooling-dependency-upkeep.md) · code in `.prettierrc.json`, `lefthook.yml`, `.github/workflows/ci.yml`, `tests/tooling-config.test.ts`
- [x] Design it (spec): `/architect developer tooling`
- [x] Build it: `/develop developer tooling`
  - [x] PR A: Prettier with Tailwind class sorting and import grouping, and the whole codebase reformatted on its own (AC-1, AC-2, AC-13)
  - [x] PR B: `next` and `eslint-config-next` pinned together, Dependabot group, config test (AC-6, AC-7)
  - [x] PR B: format check and audit gate in CI, advisory log (AC-3, AC-8, AC-9)
  - [x] PR B: lefthook hooks, editor files, import order test, `.nvmrc`, blame ignore, new README (AC-4, AC-5, AC-10, AC-11, AC-12, AC-13)
- [x] Verify it: `/check verify developer tooling` (AC-7 verified by config test; the live grouped Dependabot PR is still to be seen, see Later)
- [x] Test it: `/test developer tooling` (config tests for AC-1, AC-4, AC-5, AC-11, AC-12 added to `tests/tooling-config.test.ts`; AC-2, AC-9, AC-10 stay manual)

### 3. Error pages & monitoring · done
There is no `error.tsx`, `global-error.tsx` or `not-found.tsx`, so failures show framework defaults. 27 `console` calls are the only signal, and an order flagged `needs_review` only reaches the logs.
**Done when:** branded error and not found pages render; server and browser errors reach an error monitoring service with release info; a webhook failure or a `needs_review` order alerts a person; logs carry an order id and never a secret or card detail.
spec: [0003](../specs/0003-error-pages-monitoring/index.md)
- [x] Design it (spec): `/architect error pages & monitoring`
- [x] Build it: `/develop error pages & monitoring`
  - [x] Owner step: free Sentry account, project, token and Vercel variables (AC-4, AC-5, AC-6)
  - [x] PR A: Sentry SDK, tunnel and source maps, scrubber, and the not found, error and global error pages (AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-9, AC-11, AC-12)
  - [x] PR B: allowlist logger, every `console` call moved to it, guard test (AC-10, AC-11)
  - [x] Free plan gate, then PR C: `needs_review` and webhook failure alerts, alert rules, uptime monitor, runbook section (AC-7, AC-8, AC-9, AC-13, AC-14) (#50)
- [x] Verify it: `/check verify error pages & monitoring`
- [x] Test it: `/test error pages & monitoring` (render tests for the branded pages added in `tests/error-pages.test.ts`, AC-1, AC-2, AC-3, AC-5, AC-12; logic, webhook and config were already covered by the PR A, B and C tests)
- [x] Review it (fresh model): `/check review error pages & monitoring`
- [x] Document it: `/document error pages & monitoring`

## Slice 1: A real order can be bought, kept safe and shipped

### 12. Codebase cleanup pass · in-progress · Beta
A code-simplifier pass made 7 cleanup commits that should not change behavior (shared slug rule, `sessionFacts()`, `nameOrSlugContains()`, `pieceCount()`, unused exports dropped, nested ternaries replaced). Unit tests pass; the DB tests did not run, and one commit touches checkout and the webhook.
**Done when:** `RUN_DB_TESTS=1 npm run test` passes on a Neon dev branch; a fresh code review and `/security-review` find no change in behavior; the branch merges through the protected `main` flow.
code on branch `refactor/codebase-simplify-pass`
- [x] Build it: code-simplifier pass, one commit per area
- [x] Run the DB tests against a dev branch: `RUN_DB_TESTS=1 npm run test`
- [x] Review it (fresh model): `/code-review high` and `/security-review` on the branch (no findings)
- [x] Open the PR: `refactor: simplify code across lib, cart, checkout, admin, auth and ui`

### 13. Abuse limits for checkout and search · needs a decision
One checkout can hold up to 200 units of a product (20 lines of 10, sizes counted together) for 31 minutes, and nothing limits how often a shopper starts one, so a few accounts could keep a limited item showing sold out. Search has the same gap in a smaller way: every new query is a new cache entry and 2 to 3 database queries, with no rate limit on `/search`. Found by the cleanup audit (#12).
**Done when:** one checkout can hold at most a set number of units of any product; starting checkout is rate limited per user, with a clear message when refused; `/search` is rate limited per client; the limits are tested and written in AGENTS.md.
- [ ] Design it (spec): `/architect abuse limits for checkout and search`

### 4. Missed checkout sweep · in-progress
`orders_open_expires_idx` exists "for the sweep of open orders whose webhook may have been missed", but no job runs it. If Stripe's `expired` event never arrives, that stock stays held forever. Tracked in issue #11; it must land before the first real deployment (#10).
**Done when:** a scheduled job finds `pending` and `processing` orders past `expires_at`, asks Stripe for the session's real state, and records payment or releases stock exactly once (through the existing `releaseOrder` guards), even when the webhook arrives at the same time; a session Stripe reports as paid is never released; an order with no session is released once it is 5 minutes old; the job can't be triggered from the public internet; each run is logged; running it twice changes nothing; the "past expiry" note on `/admin/stock` says when the sweep runs instead of promising the units come back on their own.
spec: [0004](../specs/0004-missed-checkout-sweep/index.md)
- [x] Design it (spec): `/architect missed checkout sweep`
- [ ] Build it: `/develop missed checkout sweep`
  - [ ] Scheduler spike on a preview: private Schedules target proven, or the `CRON_SECRET` fallback (AC-7, AC-15)
  - [ ] Shared write path, and the expired case end to end with race and rerun tests (AC-1, AC-2, AC-4, AC-8, AC-9, AC-14)
  - [ ] Every Stripe state, open sessions and sessionless orders (AC-2, AC-3, AC-5, AC-6)
  - [ ] Per order failures, `stuck` alerts and the Sentry cron monitor (AC-10, AC-11, AC-12)
  - [ ] `/admin/stock` note, AGENTS.md, runbook, then the Sentry and Stripe owner steps (AC-13, AC-14, AC-15)
- [ ] Verify it: `/check verify missed checkout sweep`
- [ ] Test it: `/test missed checkout sweep`
- [ ] Review it (fresh model): `/check review missed checkout sweep`
- [ ] Document it: `/document missed checkout sweep`

### 5. Admin orders & fulfilment · needs a decision
The admin Orders page is a placeholder, and the order lifecycle stops at `paid`, so there is no way to mark an order shipped. Admins need a list, a detail view and a fulfilment step.
**Done when:** admins can list and filter orders by status, open one with its items, address and payment reference, and mark a paid order shipped (with an optional tracking reference); an admin can close a stale open order by hand, using the same per order logic as the missed checkout sweep (issue #11); the customer's order page shows it; every admin action checks `requireAdmin` first and is covered by `tests/admin-guards.test.ts`.
- [ ] Design it (spec): `/architect admin orders & fulfilment`

### 6. Purchase smoke test · needs a decision
Unit and DB tests are strong, but nothing drives a real browser through the whole path. One test should run the core loop (browse, add to bag, Stripe test checkout, webhook, order shows paid) against a preview.
**Done when:** one browser test completes a test card purchase on a preview deploy and sees the paid order in the account and the admin list; it runs in CI on PRs that have a preview; a failure blocks the merge.
- [ ] Design it (spec): `/architect purchase smoke test`

## Slice 2: Handle trouble and lock it down

### 14. Checkout reporting and session fixes · done
Two small gaps the cleanup audit (#12) found. The webhook's `no_order_id`, `order_not_found` and `missing_shipping` warnings are logged inside the transaction and never flushed, which breaks the "report after commit, flush before replying" rule. And if Stripe's session create times out after Stripe made the session, the order is cancelled but the session stays open.
**Done when:** those three warnings come back from the transaction as data and are logged and flushed after commit, like `review`; a timed out create tries to expire the session made under the same idempotency key; tests cover both.
- [x] Build it: `/develop checkout reporting and session fixes`
code in `src/lib/checkout-webhook.ts`, `src/app/api/stripe/webhook/route.ts`, `src/lib/checkout.ts` (`openCheckoutSession`), `src/lib/checkout-core.ts` (`mayHaveCreatedSession`)

### 7. Review resolution & refunds · needs a decision
`needs_review` orders keep their stock "until a person decides to ship or refund", but no screen lets anyone decide. Add that decision, including a refund through Stripe.
**Done when:** an admin can ship a reviewed order or refund it; a refund goes through Stripe with an idempotency key, returns the stock with a `stock_movements` row, and is confirmed by a webhook event rather than by the button; partial refunds are either supported or clearly refused.
- [ ] Design it (spec): `/architect review resolution & refunds`

### 8. Security headers & CSP · needs a decision
No Content Security Policy or security headers are set. Add them without breaking Stripe's redirect, Unsplash images or the dev tools.
**Done when:** every response carries a CSP plus `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy` and frame protection; checkout, images and admin still work; the policy is tested so a new script source can't slip in unnoticed.
- [ ] Design it (spec): `/architect security headers & CSP`

### 15. Auth and Stripe best practice review · Beta
Check the auth setup and the Stripe integration against current best practice, then turn what is worth fixing into fixes or new rows here.
**Done when:** `src/lib/auth.ts` (rate limits, secret handling, origins, cookies) and the Stripe setup (key permissions, webhook handling, Checkout options) are reviewed; each finding is fixed in its own PR or added to this scope.
- [ ] Review it: the `better-auth-security-best-practices` and `stripe:stripe-best-practices` skills

### 9. Sitemap & robots · Alpha · done
Product pages already emit structured data, but there is no `sitemap.ts` or `robots.ts`, so search engines have to find pages by crawling.
**Done when:** `/sitemap.xml` lists every category and product from the cached catalogue; `/robots.txt` points to it and disallows `/admin`, `/account`, `/cart` and `/checkout`.
- [x] Build it: `/develop sitemap & robots`
code in `src/app/sitemap.ts`, `src/app/robots.ts`, `src/lib/seo-core.ts`

## Slice 3: Run the catalogue without a database tool

### 10. Admin categories · needs a decision
The admin Categories page is a placeholder, so departments and categories can only change through the seed or Drizzle Studio.
**Done when:** admins can create, rename and reorder departments and leaf categories; a category that still has products can't be deleted; slugs stay fixed once in use; changes invalidate the `categories` tags.
- [ ] Design it (spec): `/architect admin categories`

### 11. Performance baseline · needs a decision · Beta
Fine at today's 20 products, but `products` has no index on its category or creation date, and search runs `ILIKE '%…%'` across names, descriptions and details. Measure first, then fix what the numbers show.
**Done when:** Core Web Vitals for home, category, product and search are measured on the deployed site and meet a written target; slow queries found with `EXPLAIN` get indexes through a generated migration; you decide, with numbers, whether search needs real full text or trigram support before the catalogue grows. Start from the cleanup audit's (#12) list: `/admin/stock`'s reserved count scans every open order (and `needs_review` has no index); no index on `products.category_id` or `products.created_at`; `stock_movements` sorted by `id` but indexed by `created_at`; search runs its facet and result queries one after another; `AddToBag` gets the whole product as client props. A `vercel:performance-optimizer` audit after #12 merges can feed the same list.
- [ ] Design it (spec): `/architect performance baseline`

## Deferred
Left out of this pass on purpose, kept here so the plan stays honest.
- **Go live with real payments**: Vercel Pro, a paid Neon plan for production, live Stripe keys and webhook, one real purchase and refund · from spec 0001 · GA
- **Password reset & transactional email**: account recovery, order confirmation and shipping emails · needs a decision · GA
- **Legal pages & cookie consent**: privacy policy, terms, returns, and consent if tracking is added · needs a decision
- **Product analytics**: conversion events from view to paid · needs a decision
- **Email verification & 2FA**: stronger accounts, especially for admins · needs a decision · GA
- **Product variants & stock per size**: stock is per product today · needs a decision
- **Reviews**: customer product reviews · needs a decision
- **drizzle-kit 1.0**: move once it is stable (new migrations folder format), then clear `docs/security/advisories.md` · from spec 0002 · needs a decision
- **PR title check**: enforce Conventional Commits on PR titles with a regex step in the existing CI job · from spec 0002
- **Dependabot `next` group, live check**: confirm the first Dependabot PR after a new `next` release carries both `next` and `eslint-config-next` (spec 0002 AC-7; only the config test has proven it so far) · from spec 0002

## Legend

**The decision box.** Every feature carries exactly one, the sub task whose label ends with `(spec)`. Skills find it by that `(spec)` suffix, never by an exact label. Every other box is an execution box, and `/architect` never ticks one.

**Feature lifecycle**:

| State | Set by | The feature shows |
|---|---|---|
| `planned` · needs a decision | `/scope` | one box: `Design it (spec): /architect <feature>` |
| `in-progress` (designed) | `/architect` at spec capture | `Design it` ticked; spec linked; `Build it: /develop <feature>` plus 2 to 5 milestones; the tier's closing boxes |
| `in-progress` (building) | `/develop` | milestone boxes tick one by one; code pointer filled |
| `in-progress` (verified) | `/check verify` | `Build it` and milestones ticked; `Verify it` ticked |
| `done` | you, when you decide; `/sync` reconciles | the boxes you ran ticked, skipped ones marked skipped |

- **Next step** = the first unticked box.
- **needs a decision** = run `/architect` first; otherwise go straight to `/develop`.
- **Atomic build tasks live in the spec's `## Build plan`**, not here.
- **Status** `planned` → `in-progress` → `done`, plus `existing` (built before this workflow) and `dropped` (taken out of scope, kept for history).
- **Workflow tier tag** beside a heading (for example `· Beta`) sets that feature's process above or below the project default; no tag means it uses the default.
- **Workflow** (header line): Prototype = nothing after `/develop`; Alpha = `/check verify`; Beta = `/check verify` then `/test`; GA = adds a fresh `/check review` then `/document`.
