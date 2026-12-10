<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status

Next.js (App Router, `src/` dir) + TypeScript + Tailwind v4 + Better Auth + Drizzle ORM + Neon Postgres. The storefront UI, a DB-backed catalogue (products, categories, stock), collection/new-arrivals/search pages, email/password auth (sign up, sign in, sign out, `/account`, admin-only `/admin`), a cookie-backed cart (`/cart`), Stripe Checkout for signed-in shoppers, order history (`/account/orders`, paginated, plus `/account/orders/[id]`), and the admin area (`/admin` layout and nav; product management at `/admin/products`, `/admin/products/new` and `/admin/products/[id]`; inventory at `/admin/stock`; Categories and Orders sections are placeholders so far) exist. Payment is confirmed only by the Stripe webhook (`/api/stripe/webhook`). Branded not found and error pages, Sentry error reporting and email alerts for money problems exist (spec 0003). No reviews or product variants. No social login, password reset, email verification or 2FA yet.

Node 22 or 24 (`engines` in `package.json` is `>=22 <25`); CI and Vercel run Node 24. The cap keeps Vercel from picking a newer major than CI; raise both together.

## Commands

- `npm run dev` / `build` / `start` — Next.js (Turbopack)
- `npm run lint` — ESLint (flat config, `eslint.config.mjs`)
- `npm run format` / `format:check` — Prettier (`.prettierrc.json`, with `@ianvs/prettier-plugin-sort-imports` and `prettier-plugin-tailwindcss`). Imports go Node built ins, then packages, then `@/`, then relative; `tests/import-order.test.ts` pins that order. Don't let an editor's Organize or Sort Imports run on save (`.vscode/settings.json` turns them off).
- Git hooks: `lefthook.yml` installs on `npm install` (skipped when `CI` is set) and runs `eslint --fix` then Prettier on staged files at commit. `--no-verify` skips it, but CI's format check still catches it.
- `next` and `eslint-config-next` are pinned to the same exact version and move together (Dependabot `next` group, checked by `tests/tooling-config.test.ts`). Upgrade both or neither.
- `npm run typecheck` — `next typegen && tsc --noEmit` (route types like `PageProps` only exist after typegen, so a fresh clone needs it)
- `npm run db:generate` / `db:push` / `db:studio` — drizzle-kit
- `npm run db:migrate` — `tsx src/db/migrate.ts`, the only way any environment migrates (CI, every Vercel build, manual runs); never call `drizzle-kit migrate` directly. It holds an advisory lock so only one migration runs at a time, and refuses to connect if `MIGRATE_EXPECT_HOST` is set and the host differs
- `npm run db:seed` — `tsx src/db/seed.ts`, idempotent catalogue seed
- `npm run test` — Vitest (`vitest.config.mts`, tests in `tests/`). `RUN_DB_TESTS=1 npm run test` also runs `tests/auth.db.test.ts`, `tests/checkout.db.test.ts`, `tests/orders.db.test.ts`, `tests/admin.db.test.ts` and `tests/migrate.db.test.ts` against `DATABASE_URL`; they create and delete their own users (and a test product), but point it at a dev branch, never production. Vitest aliases `server-only` to an empty module (`tests/support/empty.ts`), so `server-only` modules can be imported in tests, and runs test files one at a time because the DB tests share one database.
- CI (`.github/workflows/ci.yml`) runs a format check, `npm audit --audit-level=high`, lint, typecheck and unit tests on every PR and push to `main`. Build and DB tests run only when the `DATABASE_URL` repository secret is set (point it at a Neon dev branch); fork PRs never get secrets, so those steps skip.
- New CI steps go inside that one job: the ruleset requires its name, so a new job would need a ruleset change. The audit fails on any high or critical advisory; accepted moderate ones are listed with a reason in `docs/security/advisories.md`.
- Also on PRs: CodeQL (`.github/workflows/codeql.yml`, `security-extended` queries for TypeScript and the workflows) and Claude review (`.github/workflows/claude-review.yml`, `anthropics/claude-code-action@v1` on the owner's subscription via the `CLAUDE_CODE_OAUTH_TOKEN` secret; skips drafts, forks and Dependabot). On later pushes it re-checks its own unresolved inline findings; ones it judges fixed get a "Rechecked … fixed" reply and are resolved by a scripted workflow step, not by the model. Dependabot (`.github/dependabot.yml`) opens grouped weekly npm and monthly Actions updates; alerts and security updates are on in repo settings.
- `main` is protected by the "Protect main" repository ruleset, which has no bypass, admins included. There are no direct or force pushes and no branch deletion. Changes land through a squash-merged PR that is up to date with `main`, with these checks green: `Lint, typecheck, test, build`, `Analyze (javascript-typescript)`, `Analyze (actions)` and `review`. Every review thread must be resolved, and no CodeQL high or error alerts may be open. Head branches are deleted on merge.
- `npm run auth:set-role -- <email> <customer|admin>` — the only way to change a role; also ends that user's sessions.

## Branches, commits and PR titles

The owner uses [Conventional Commits](https://www.conventionalcommits.org/) for branch names and PR titles. Follow it for every new branch and PR.

- **Types:** `feat`, `fix`, `docs`, `style`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`, `revert`. Use `style` only for changes that alter formatting and nothing else (no change in behavior). Pick by what the change does for the store, not by which files it touches (a migration that adds a feature is `feat`).
- **Branch:** `<type>/<short-kebab-description>`, e.g. `feat/hosting-environments`, `fix/cart-stock-clamp`, `ci/preview-db-cleanup`.
- **PR title:** `<type>(<optional scope>): <summary>`, lowercase after the colon, imperative, no trailing period, e.g. `feat(hosting): host on Vercel with a guarded migration wrapper`. Add `!` after the type or scope for a breaking change (`feat(checkout)!: …`). Scopes are areas of the app, such as `cart`, `checkout`, `admin`, `auth`, `catalogue`, `hosting`, `db`.
- **Commits:** PRs are squash merged, so the PR title becomes the commit on `main`. Commits on a branch should use the same format, but only the title is load bearing.
- Dependabot's own branches (`dependabot/…`) and titles are exempt; `vercel.json`'s `ignoreCommand` matches its `dependabot/*` prefix.

## Build approach

Tracer Bullet: each fix ships end to end (code, tests and docs) as one PR through the protected `main` flow.

## Next.js version caveat

`AGENTS.md` warns that this Next.js version (16.x) has breaking changes from older releases. Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code. `next.config.ts` enables `cacheComponents` and `partialPrefetching`, and wires Tailwind through a Turbopack `@tailwindcss/turbopack` loader rule rather than a PostCSS config.

## Architecture

Auth and DB are wired together through a single chain:

- `src/db/index.ts` creates the Drizzle client using the Neon HTTP driver (`drizzle-orm/neon-http`) and throws at import time if `DATABASE_URL` is unset. It imports `* as schema` from `src/db/schema.ts`.
- `src/lib/auth.ts` builds the Better Auth server instance on top of that client with `drizzleAdapter(db, { provider: "pg" })`, email/password enabled, and the `nextCookies()` plugin (needed so server actions can set cookies).
- `src/app/api/auth/[...all]/route.ts` exposes the auth instance via `toNextJsHandler(auth)`.
- `src/lib/auth-client.ts` is the browser-side Better Auth client (uses `NEXT_PUBLIC_APP_URL` as base URL).

Better Auth's tables (`user`, `session`, `account`, `verification`, `rate_limit`) live in their **own generated file**, `src/db/auth-schema.ts`, re-exported from `src/db/schema.ts` so `drizzle.config.ts` still sees one entry point. Never generate into `schema.ts` — the generator overwrites the file it is pointed at. After changing auth config or plugins, regenerate with the CLI pinned to the installed version:

```sh
npx auth@1.7.29 generate --config src/lib/auth.ts --output src/db/auth-schema.ts
```

then re-apply the hand edits noted at the top of that file (`user.role` NOT NULL + `user_role_check`), and `npm run db:generate` / `npm run db:migrate`.

### Sessions and authorization

- **One data-access layer:** `src/lib/session.ts` (`server-only`) exposes `getCurrentUser()` (React-`cache`d per request), `requireUser(next)` and `requireAdmin(next)`. Nothing else calls `auth.api.getSession`. They return a narrow `SessionUser`, never the raw session or token.
- **Session reads are never `use cache`d**, so sign-out and role changes apply on the next request. They read request headers, so callers sit inside `<Suspense>`; keep them out of layouts' top level.
- **Every protected page, server action and route handler calls `requireUser` / `requireAdmin` itself.** Layouts don't re-run on client navigation, and `src/proxy.ts` only checks a session cookie *exists* (UX redirect, not security). `requireAdmin` 404s signed-in non-admins.
- **Admin area (`src/app/admin/`):** `layout.tsx` renders the site chrome and `AdminFrame` (`src/components/admin/admin-frame.tsx`), which shows the admin nav (`admin-nav.tsx`, sections in `src/lib/admin-nav.ts`) to admins only and 404s signed-in customers, so they see no admin links. It never redirects: signed-out visitors get the bare page, whose own check redirects with the right `next`. That layout check hides chrome only; Next renders page segments independently of layouts. Each admin page calls `requireAdmin("<its own path>")` first, and each admin server action calls `requireAdmin` before reading its input or touching the database. The one exception is `changeStockAction`, which reads its `from` field first, only to choose an allowlisted sign-in return page. `tests/admin-guards.test.ts` finds every admin `page.tsx`, `layout.tsx`, `route.ts` and `actions.ts` on disk and fails if any of them does work for a non-admin, so new files are covered automatically.
- **Admin product writes:** actions in `src/app/admin/products/actions.ts` validate every field with `src/lib/admin-core.ts` (prices parsed from dollar strings to integer cents without floats, slugs, sizes, Unsplash-only image URLs) and write through `src/lib/admin.ts` (`server-only`, never cached). Products are filed only under leaf categories (a child of a department). A slug is fixed once a product exists, because carts and links use it. Edits carry the product's `updated_at` as a version and are refused if someone saved in between; only admin detail saves bump `updated_at` (checkout and stock writes don't), so a checkout never makes an open edit stale. After a write, invalidate `products` and `product:${slug}`.
- **Admin stock (`/admin/stock`, `src/app/admin/stock/actions.ts`, `changeStock` in `src/lib/admin.ts`):** stock is the product's availability (0 = sold out) and is never written by the details form. "Set" is compare-and-set against the quantity the admin saw (`expected`), because checkout reserves stock concurrently; "Adjust" is a relative ±N that can't conflict but must stay within 0..100000. Adjust is refused below 0, and above 100000 only when adding, so units can still be removed if a release left stock over the cap. Both lock the row and append a `stock_movements` row in one transaction. The overview shows on hand (already net of reservations) and reserved (orders in `pending`/`processing`/`needs_review` whose stock isn't released), flagging units held by unpaid `pending` checkouts past `expires_at` and units held by `needs_review` orders; it is never cached. Stock history is ordered by `stock_movements.id`, not `created_at`: `now()` is the transaction start time, while ids are assigned under the row lock. The stock form always takes the current quantity from page props (every action result calls `refresh()`), never from action state.
- **Roles:** `user.role` is a Better Auth `additionalField` with `input: false` — no HTTP request can set it. Change it with `npm run auth:set-role`.
- **Sign-in/up run in the browser** via `authClient` so requests pass through `/api/auth/*`, where rate limiting (`rate_limit` table, stricter rules on `/sign-in/email` and `/sign-up/email`) and origin checks apply. Calling `auth.api.signInEmail` from server code bypasses both.
- **`?next=` is untrusted:** always pass it through `safeNext()` in `src/lib/redirects.ts`.

`src/lib/auth.ts` pins `baseURL` and `trustedOrigins` from `BETTER_AUTH_URL`, and throws at import if neither that nor `NEXT_PUBLIC_APP_URL` is set. Without a base URL, Better Auth derives the origin from request headers and builds its trusted-origin list from that, which weakens CSRF and redirect handling. The address itself comes from `resolveAppUrl` (`src/lib/app-url.ts`, also used by `src/lib/origin.ts` and `next.config.ts`): an explicit `BETTER_AUTH_URL` or `NEXT_PUBLIC_APP_URL` wins, otherwise on a Vercel preview only the branch address (`VERCEL_BRANCH_URL`). Production never falls back to a `vercel.app` address, and the rule never reads request data.

The Neon HTTP driver does not support interactive transactions. Code that must read-then-write atomically uses `withTransaction` from `src/db/tx.ts` (WebSocket `neon-serverless` driver, one Pool per call); everything else stays on the HTTP client in `src/db/index.ts`.

### Cart

- **The cart is one httpOnly cookie** (`cart`, 30 days) holding only `{slug, size, quantity}` lines — no cart table. Names, prices and stock always come from the database; the cookie is untrusted input that `parseCart` validates and every read re-checks.
- **Rules are pure functions** in `src/lib/cart-core.ts` (parse, add, set quantity, remove, `reconcile`, subtotal) and are unit-tested in `tests/cart-core.test.ts`. Put new cart logic there, not in actions or components.
- **The cookie is written only through `src/lib/cart.ts`** (`writeCartCookie`, `saveReconciledCart`, `removePurchasedFromCart`), and only from server actions and route handlers: the cart actions in `src/app/cart/actions.ts`, `startCheckout` (saves the bag as buyable now when it refuses), and `/checkout/complete` (removes the order's own lines once, tracked by the `cart_purchased` cookie). **Server actions in `src/app/cart/actions.ts` are the only writers of shopper changes.** Each reads the cookie, re-reads products fresh, applies a `cart-core` rule and writes the cookie back. Clients send slugs, sizes, line keys and quantities — never prices.
- **Cart reads are fresh, not `use cache`d:** `getCartProducts` in `src/lib/cart.ts` deliberately bypasses the minutes-long catalogue cache so stock checks and prices are current. It lives outside `catalogue.ts` so "every catalogue export is cached" stays true.
- **Stock is per product, not per size**, so the cap applies to a product's total across all its size lines. The cart does not reserve stock; checkout does (see Checkout).
- **Rendering can't set cookies.** `getCart()` reconciles for display only (hiding/clamping lines with notices). Actions build on `prepareForChange`: the product being changed is fully reconciled, other lines are pruned only for permanent reasons (product deleted, size gone) and keep their quantities, so an item that is merely sold out *right now* survives unrelated changes and reappears on restock. Notices therefore say "right now", never "was removed". The header badge (`getCartCount`) counts the raw cookie to avoid a DB read on every page.
- Money in the cart is integer cents for all arithmetic; `reconcile` (the cart's mapping layer) also returns display units (`unitPrice`, `lineTotal`, `subtotal`), so components call `formatPrice` and never divide cents.
- **Live status messages:** use `LiveStatus` (`src/components/live-status.tsx`), which stays mounted and only changes text. Never put a `key` on a `role="status"` element — a remounted live region is not announced.

### Checkout

- **Prices, totals and stock come from PostgreSQL only.** `startCheckout` (`src/app/checkout/actions.ts`) reads the cart cookie for slugs/sizes/quantities, plus one form field: `confirm`, the id of the paid order the shopper was warned about and chose to buy again after. It silences the warning for that order only and changes no price or quantity. A price change since the bag was viewed is not a refusal: the order takes the current price, which Stripe's page shows. Totals above `MAX_ORDER_CENTS` ($999,999.99, Stripe's per-session limit, well inside the `integer` columns) are refused with their own message. Pure rules (`draftOrder`, `toStripeLineItems`, `sessionMatchesOrder`) live in `src/lib/checkout-core.ts`; DB and Stripe side effects in `src/lib/checkout.ts`.
- **Stock is checked twice:** a fresh `getCartProducts` + `reconcile` before anything is written (any notice ⇒ refuse, shopper reviews `/cart`), then `reserveOrder` locks the rows `FOR UPDATE` (in id order), re-runs the same rules, decrements stock with `stock_quantity >= n` guards, and writes the order + item snapshots in one transaction. Checkout refuses rather than clamps.
- **Stripe owns payment only.** Sessions use inline `price_data` from the order rows (no Stripe catalogue), `client_reference_id` = `metadata.order_id` = order id, idempotency key per order. The order's `expires_at` is 31 min (`CHECKOUT_TTL_MS`); the session asks Stripe for 32 min (`SESSION_TTL_MS`), so one SDK retry still clears Stripe's 30-minute minimum. Never pass `payment_method_types`. The client is `getStripe()` in `src/lib/stripe.ts` (lazy, pinned API version); redirect URLs come from `appOrigin()`, never request headers.
- **Nothing outside the webhook sets `paid`.** `/checkout/complete` (route handler) looks up the order for the signed-in owner, asks Stripe's API about the session, and at most moves `pending` ⇒ `processing` (or `needs_review` on amount/currency/reference mismatch); it also empties the bag. `/checkout/cancel` expires the session and releases stock (`cancelled`), or records completion if Stripe says the session finished in another tab. Both are GET route handlers because Stripe's success and cancel redirects are GETs, so they can't use a form post's origin check. Instead each requires the signed-in owner, validates the id format, touches only that user's own order, and cancel acts only on a `pending` order named by its unguessable UUID. Keep it that way: never let either one act on an order found by anything other than the owner-scoped lookups. `tests/checkout-routes.test.ts` covers both handlers, and `tests/checkout.db.test.ts` replaces `getStripe` with a fake to cover `openCheckoutSession`, `closeCheckout` and `recordCompletedSession` against real rows.
- **Stock goes back at most once:** `releaseOrder` updates the order only `WHERE status IN (from) AND stock_released_at IS NULL` and restocks only if that matched. One `pending` order per user; a new checkout closes the old one first.
- **Webhook (`src/app/api/stripe/webhook/route.ts`, logic in `src/lib/checkout-webhook.ts`) is the only writer of `paid`.** It verifies `Stripe-Signature` on the raw body (`request.text()`) with `STRIPE_WEBHOOK_SECRET` before parsing (bad/missing ⇒ 400), handles only `checkout.session.completed`, `.async_payment_succeeded`, `.async_payment_failed` and `.expired` (others ⇒ 200, ignored), and returns 500 on failure so Stripe retries.
- **Idempotency is two-layered:** each event runs in one transaction that first inserts its id into `stripe_events` (`ON CONFLICT DO NOTHING`; no row ⇒ duplicate, no-op) and locks the order `FOR UPDATE`; then `planTransition` (pure, `checkout-core.ts`) decides from the current status, so out-of-order or equivalent events can't double-apply. `paid` never regresses; payment for an order whose stock was already returned, a mismatched amount/currency/reference, or a session the order no longer points to ⇒ `needs_review`. Flagging a replaced session changes only the order's status, never its recorded payment, PaymentIntent or address. No webhook write replaces a stored PaymentIntent or address with a missing one (e.g. `async_payment_succeeded` after a `completed` that carried the address).
- **`needs_review` keeps its stock.** Money may have been taken, so no event releases it; a person decides to ship or refund. `/admin/stock` counts it as reserved and flags it "under review", and the flag is reported as `order.needs_review` (see Monitoring and logging).
- **Shipping comes from the event payload, which follows the webhook endpoint's API version**, not the client's pinned one. `shippingOf` reads `collected_information.shipping_details` and falls back to the older top-level `shipping_details`; a completed session with neither is logged. Keep the endpoint's API version current.
- After stock changes, invalidate `product:${slug}` and `products` (`updateTag` in actions, `revalidateTag(tag, { expire: 0 })` in route handlers).

### Monitoring and logging

Spec 0003 (`docs/specs/0003-error-pages-monitoring/`). Sentry alert rules and the uptime monitor are set up in Sentry, described in `docs/deployment.md` (Monitoring).

- **Server code logs only through `log`** (`src/lib/log.ts`: `log.info`, `log.warn`, `log.error`, `log.flush`). Each call is one JSON line `{ level, event, ...fields, error? }`; `warn` and `error` also go to Sentry, `info` stays in the logs. No `console` call outside `src/lib/log.ts` and `src/db/`, and only the logger, the two `src/instrumentation*.ts` files and `src/components/error-view.tsx` import the Sentry SDK; `tests/log-guard.test.ts` scans `src/` and fails otherwise.
- **Fields are allowlisted.** Only keys in `ALLOWED_FIELDS` (`src/lib/monitoring.ts`) with plain values get through; anything else, including whole objects, is dropped. Never log an email, name, address, cookie, header or a whole Stripe object. Adding a key is a code change with a test. Errors are reduced by `describeError`, with database query params redacted.
- **Event names are stable** (`area.what`, e.g. `checkout.start_failed`). Sentry alert rules match `order.needs_review` and `stripe_webhook.failed` by name, so renaming one means changing its rule; `tests/log-fingerprints.test.ts` pins their fingerprints.
- **Report after the write is stored, and flush before replying.** Nothing is reported from inside a transaction (`applyCheckoutEvent` returns `review` and the route reports it after commit). Route handlers that report await `log.flush(…)` before responding so Vercel doesn't freeze the function first. The logger never throws and `flush` never rejects.
- **Sentry runs only on Vercel `production` and `preview` with `NEXT_PUBLIC_SENTRY_DSN` set** (`reportingEnabled`); local dev and tests send nothing. Errors only: no tracing, replay or session data. Every event passes `scrubEvent`. Browser reports go through the `/monitoring` tunnel, so `src/proxy.ts`'s matcher must never cover it. The release is the commit SHA; client source maps are uploaded, then deleted.
- **Error pages:** `not-found.tsx` renders inside the site chrome; `error.tsx` and `global-error.tsx` share `ErrorView`, which shows Next's digest as the reference code (it equals the event's `digest` tag, set in `onRequestError`), never the message or stack, and reports to Sentry only errors without a digest (server ones were already reported). Better Auth's logger goes through `logAuthMessage` too.

## Database conventions

Follow these when extending the schema or adding queries.

- **Migrations are versioned, not pushed.** `npm run db:generate` writes SQL into `drizzle/`, `npm run db:migrate` applies it, and both the schema change and the generated SQL are committed together. Do not use `db:push` on a schema that already has migrations, and never hand-edit a migration that has been applied — generate a follow-up instead.
- **Migrations are expand then contract.** Every Vercel build migrates while the old deployment still serves, and instant rollback restores code but never schema. Add a nullable column or a new table first, ship the code that uses it, and drop or rename only in a later PR once no deployed code uses the old shape.
- **Seeds are idempotent.** `src/db/seed.ts` upserts with `onConflictDoUpdate` on a unique key for every row, so it can be re-run safely. Stock is the exception: it is set only when a product is first inserted, so re-seeding never resets live stock behind the movement log. It imports `./index` and `./schema` *lazily inside the seed function* (relative paths, after `dotenv` has run) because `src/db/index.ts` throws at import time without `DATABASE_URL`, and because the `@/*` alias only resolves inside the Next build.
- **Money is stored in minor units.** Integer `*_cents` columns, never float or `numeric`. Conversion to display units happens in the mapping layer.
- **Every stock change is logged.** `stock_movements` is an append-only record (`delta`, `quantity_after`, `reason` ∈ `admin_set`/`admin_adjust`/`reserve`/`release`, `order_id`, `actor_user_id`, `note`) written in the same transaction as the change to `products.stock_quantity`, which stays the source of truth. Any new code that changes stock must insert a movement too. `products_stock_quantity_check` makes negative stock impossible in the database.
- **Stock is a quantity, not a status.** `products.stock_quantity` is the single source of truth; the three-state `in-stock` / `low-stock` / `out-of-stock` label is derived by `toStock()` in `src/lib/stock.ts` (pure, re-exported from `src/lib/catalogue.ts`) against a `LOW_STOCK_AT` threshold. Do not add a status column alongside it.
- **Taxonomy is one self-referencing table.** `categories.parent_id` points back at `categories.id`; a row with `parent_id IS NULL` is a department. Self-relations need an explicit `relationName` on both sides of `relations()` so Drizzle can tell parent from children.
- **The UI renders against mapped types, not row types.** `src/lib/catalogue.ts` owns the `Product` / `Category` / `Stock` types the components import, and a private `toProduct()` maps DB rows onto them. Change the schema freely; absorb the difference in the mapper rather than editing components.
- **Every exported query in `src/lib/catalogue.ts` is cached.** (The cart's `getCartProducts` is the deliberate exception — see Cart.) `cacheComponents` is enabled, so an uncached `await` makes the whole subtree dynamic. Each query in `catalogue.ts` declares `"use cache"`, `cacheLife("minutes")` (bounded because stock rides in the same entry) and `cacheTag("products", \`product:${slug}\`)`. Mutations should invalidate with `revalidateTag`. Arguments to a cached function become part of its cache key, so pass slugs and other scalars — never whole objects.
- **Orders are financial records.** `orders.user_id` references `user` with `ON DELETE RESTRICT`; `order_items` snapshot slug, name, size and price so catalogue edits never change a past order (`product_id` becomes NULL if the product is deleted). `orders.status` is our lifecycle (`orderStatuses` in `schema.ts`, mirrored by `orders_status_check`); `stripe_payment_status` only records what Stripe last reported. CHECK constraints enforce totals, "paid ⇒ `paid_at` + PaymentIntent", "failed/expired/cancelled ⇒ `stock_released_at`", and a partial unique index allows one `pending` order per user. `stripe_events` is the webhook dedupe ledger (event id PK). Status changes only ever come from verified Stripe data, never the client.
- **Order reads are owner-scoped in SQL and never cached.** `src/lib/orders.ts` filters every query by `user_id` (`listOrdersForUser` pages with `limit pageSize + 1`, ordered by `created_at, id` desc); pure helpers (`parseOrderPage` for the untrusted `?page=`, `orderNumber`, `addressLines`, `orderProgress`) live in `src/lib/orders-core.ts`. Pages load a single order only through `requireOwnOrder` (`src/lib/order-access.ts`): session, id format, then the owner-scoped query; anything else 404s, so "not yours" and "doesn't exist" look the same.
- **Ordering is explicit.** `WHERE slug IN (...)` has no ordering guarantee; `getProductsBySlugs` restores the requested order in JS. Curated homepage rows live as slug arrays in `src/lib/home-content.ts`, not as DB flags.
- **Category queries carry their own tags.** Category reads in `catalogue.ts` tag `categories` and `category:${slug}` (search and category product lists tag both `products` and `categories`). The admin "refresh catalogue" action (`refreshCatalogue` in `src/app/admin/actions.ts`) invalidates `products` and `categories`, e.g. after editing rows in Drizzle Studio.
- **`LIKE` patterns are always escaped.** Storefront search and admin lists build text-match patterns only through `toContainsPattern` (`src/lib/like-pattern.ts`), which escapes `%`, `_` and `\`. The storefront query is cut to `MAX_SEARCH_QUERY` (100, `src/lib/search-limits.ts`) before searching, because it becomes part of the search's cache key.

## Hosting

Vercel hosts the store; the runbook is `docs/deployment.md` (environments, variables, migrations, rollback, secret audit, monitoring, going live).

- **Production** deploys when a PR is squash merged to `main`, on its custom domain, with its own Neon project and its own Stripe sandbox and webhook endpoint. **Previews** deploy per pushed branch and work only on the branch address; the Vercel Neon integration gives each one a Neon branch `preview/<git branch>` in the dev project. No secret is shared between environments.
- `vercel.json`: functions in `fra1` (next to Neon `aws-eu-central-1`), `buildCommand` is `npm run db:migrate && npm run build` (a failed migration fails the build and the live deployment keeps serving), and `ignoreCommand` skips `dependabot/*` branches. Production sets `MIGRATE_EXPECT_HOST`, so a build can only migrate the production database.
- `.github/workflows/preview-db-cleanup.yml` deletes a preview's Neon branch when its PR closes or merges, when its Git branch is deleted, and in a daily sweep. It only deletes `preview/*` branches the Vercel integration created, never default or protected ones, and needs the `NEON_API_KEY` secret and `NEON_DEV_PROJECT_ID` variable. The dev project's free plan holds at most 10 branches.

## Environment

Copy `.env.example` to `.env.local`. Required: `DATABASE_URL` (Neon pooled string), `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`, `STRIPE_SECRET_KEY` (a sandbox restricted key `rk_test_…`; only read when checkout runs, so builds don't need it), `STRIPE_WEBHOOK_SECRET` (`whsec_…`; locally from `stripe listen`, in deployments from the Dashboard endpoint). Sentry is optional locally: `NEXT_PUBLIC_SENTRY_DSN` turns reporting on (Vercel production and preview only), and `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_AUTH_TOKEN` are build time only, for source map upload; without the token the build skips the upload and still passes. `drizzle.config.ts` loads `.env.local` first, then `.env`. `.env*` is gitignored except `.env.example`.

`neon init` writes its pulled variables into `.env`, so put local overrides in `.env.local` — it wins, and the next `neon env pull` will not clobber them.

### Secret handling

- **Never commit a real secret.** `.env.example` carries unusable placeholders only; the committed file is public. Anyone who copies a plausible-looking placeholder into a deployment is running on a published secret.
- **Better Auth only fails closed on its own default secret**, and only in production. A short or low-entropy value logs a warning and runs, so the value has to be genuinely random — 32 bytes, base64. `npm run build` surfacing `should be at least 32 characters` or `appears low-entropy` means the secret never loaded.
- **Every environment gets its own secret.** Never reuse the development value in preview or production.
- **The secret is a full-trust key, not just cookie integrity.** Sessions are random tokens checked against the `session` table, so a leaked secret cannot mint one directly — but it *does* sign the HS256 email-verification and change-email tokens that the unauthenticated `GET /api/auth/verify-email` accepts. A forged token rewrites a victim's email address, and a password reset then lands in the attacker's inbox. Treat leakage as account takeover.
- **Never enable `session.cookieCache`** without reading how it works. It makes the cached session trusted without a database lookup, which turns the secret into a direct session-forgery key. The default `compact` and `jwt` strategies are signed but *not* encrypted, so the cookie holder can also read the session and user payload.
- **Rotate with `BETTER_AUTH_SECRETS`**, comma-separated `<version>:<secret>` entries. The highest-priority entry signs and the rest decrypt, so rotation is non-destructive for data at rest but **still logs every session out** — signature verification only ever uses the current key. Pending verification links break too.
- `.claude/settings.json` denies reading and editing `.env*`, including `.env.example`. Keep that rule; it means secret edits are done by hand, not by an agent.

Path alias: `@/*` maps to `src/*`.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
