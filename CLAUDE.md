# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status

Next.js (App Router, `src/` dir) + TypeScript + Tailwind v4 + Better Auth + Drizzle ORM + Neon Postgres. The storefront UI, a DB-backed catalogue (products, categories, stock), collection/new-arrivals/search pages, email/password auth (sign up, sign in, sign out, `/account`, admin-only `/admin`), and a cookie-backed cart (`/cart`) exist. No orders, checkout, payment, reviews or product variants. No social login, password reset, email verification or 2FA yet.

## Commands

- `npm run dev` / `build` / `start` — Next.js (Turbopack)
- `npm run lint` — ESLint (flat config, `eslint.config.mjs`)
- `npm run typecheck` — `next typegen && tsc --noEmit` (route types like `PageProps` only exist after typegen, so a fresh clone needs it)
- `npm run db:generate` / `db:migrate` / `db:push` / `db:studio` — drizzle-kit
- `npm run db:seed` — `tsx src/db/seed.ts`, idempotent catalogue seed
- `npm run test` — Vitest (`vitest.config.mts`, tests in `tests/`). `RUN_DB_TESTS=1 npm run test` also runs `tests/auth.db.test.ts` against `DATABASE_URL`; it creates and deletes its own users, but point it at a dev branch, never production.
- CI (`.github/workflows/ci.yml`) runs lint, typecheck and unit tests on every PR and push to `main`. Build and DB tests run only when the `DATABASE_URL` repository secret is set (point it at a Neon dev branch); fork PRs never get secrets, so those steps skip.
- `npm run auth:set-role -- <email> <customer|admin>` — the only way to change a role; also ends that user's sessions.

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
npx auth@1.7.18 generate --config src/lib/auth.ts --output src/db/auth-schema.ts
```

then re-apply the hand edits noted at the top of that file (`user.role` NOT NULL + `user_role_check`), and `npm run db:generate` / `npm run db:migrate`.

### Sessions and authorization

- **One data-access layer:** `src/lib/session.ts` (`server-only`) exposes `getCurrentUser()` (React-`cache`d per request), `requireUser(next)` and `requireAdmin(next)`. Nothing else calls `auth.api.getSession`. They return a narrow `SessionUser`, never the raw session or token.
- **Session reads are never `use cache`d**, so sign-out and role changes apply on the next request. They read request headers, so callers sit inside `<Suspense>`; keep them out of layouts' top level.
- **Every protected page, server action and route handler calls `requireUser` / `requireAdmin` itself.** Layouts don't re-run on client navigation, and `src/proxy.ts` only checks a session cookie *exists* (UX redirect, not security). `requireAdmin` 404s signed-in non-admins.
- **Roles:** `user.role` is a Better Auth `additionalField` with `input: false` — no HTTP request can set it. Change it with `npm run auth:set-role`.
- **Sign-in/up run in the browser** via `authClient` so requests pass through `/api/auth/*`, where rate limiting (`rate_limit` table, stricter rules on `/sign-in/email` and `/sign-up/email`) and origin checks apply. Calling `auth.api.signInEmail` from server code bypasses both.
- **`?next=` is untrusted:** always pass it through `safeNext()` in `src/lib/redirects.ts`.

`src/lib/auth.ts` pins `baseURL` and `trustedOrigins` from `BETTER_AUTH_URL`, and throws at import if neither that nor `NEXT_PUBLIC_APP_URL` is set. Without a base URL, Better Auth derives the origin from request headers and builds its trusted-origin list from that, which weakens CSRF and redirect handling.

The Neon HTTP driver does not support interactive transactions; switch to the `neon-serverless` (WebSocket) driver in `src/db/index.ts` if transactions are needed.

### Cart

- **The cart is one httpOnly cookie** (`cart`, 30 days) holding only `{slug, size, quantity}` lines — no cart table. Names, prices and stock always come from the database; the cookie is untrusted input that `parseCart` validates and every read re-checks.
- **Rules are pure functions** in `src/lib/cart-core.ts` (parse, add, set quantity, remove, `reconcile`, subtotal) and are unit-tested in `tests/cart-core.test.ts`. Put new cart logic there, not in actions or components.
- **Server actions in `src/app/cart/actions.ts` are the only writers.** Each reads the cookie, re-reads products fresh, applies a `cart-core` rule and writes the cookie back. Clients send slugs, sizes, line keys and quantities — never prices.
- **Cart reads are fresh, not `use cache`d:** `getCartProducts` in `src/lib/cart.ts` deliberately bypasses the minutes-long catalogue cache so stock checks and prices are current. It lives outside `catalogue.ts` so "every catalogue export is cached" stays true.
- **Stock is per product, not per size**, so the cap applies to a product's total across all its size lines. The cart does not reserve stock; checkout must decrement it atomically (needs the `neon-serverless` driver for a transaction).
- **Rendering can't set cookies.** `getCart()` reconciles for display only (hiding/clamping lines with notices). Actions build on `prepareForChange`: the product being changed is fully reconciled, other lines are pruned only for permanent reasons (product deleted, size gone) and keep their quantities, so an item that is merely sold out *right now* survives unrelated changes and reappears on restock. Notices therefore say "right now", never "was removed". The header badge (`getCartCount`) counts the raw cookie to avoid a DB read on every page.
- Money in the cart is integer cents for all arithmetic; `reconcile` (the cart's mapping layer) also returns display units (`unitPrice`, `lineTotal`, `subtotal`), so components call `formatPrice` and never divide cents.
- **Live status messages:** use `LiveStatus` (`src/components/live-status.tsx`), which stays mounted and only changes text. Never put a `key` on a `role="status"` element — a remounted live region is not announced.

## Database conventions

Follow these when extending the schema or adding queries.

- **Migrations are versioned, not pushed.** `npm run db:generate` writes SQL into `drizzle/`, `npm run db:migrate` applies it, and both the schema change and the generated SQL are committed together. Do not use `db:push` on a schema that already has migrations, and never hand-edit a migration that has been applied — generate a follow-up instead.
- **Seeds are idempotent.** `src/db/seed.ts` upserts with `onConflictDoUpdate` on a unique key for every row, so it can be re-run safely. It imports `./index` and `./schema` *lazily inside the seed function* (relative paths, after `dotenv` has run) because `src/db/index.ts` throws at import time without `DATABASE_URL`, and because the `@/*` alias only resolves inside the Next build.
- **Money is stored in minor units.** Integer `*_cents` columns, never float or `numeric`. Conversion to display units happens in the mapping layer.
- **Stock is a quantity, not a status.** `products.stock_quantity` is the single source of truth; the three-state `in-stock` / `low-stock` / `out-of-stock` label is derived in `src/lib/catalogue.ts` via `toStock()` against a `LOW_STOCK_AT` threshold. Do not add a status column alongside it.
- **Taxonomy is one self-referencing table.** `categories.parent_id` points back at `categories.id`; a row with `parent_id IS NULL` is a department. Self-relations need an explicit `relationName` on both sides of `relations()` so Drizzle can tell parent from children.
- **The UI renders against mapped types, not row types.** `src/lib/catalogue.ts` owns the `Product` / `Category` / `Stock` types the components import, and a private `toProduct()` maps DB rows onto them. Change the schema freely; absorb the difference in the mapper rather than editing components.
- **Every exported query in `src/lib/catalogue.ts` is cached.** (The cart's `getCartProducts` is the deliberate exception — see Cart.) `cacheComponents` is enabled, so an uncached `await` makes the whole subtree dynamic. Each query in `catalogue.ts` declares `"use cache"`, `cacheLife("minutes")` (bounded because stock rides in the same entry) and `cacheTag("products", \`product:${slug}\`)`. Mutations should invalidate with `revalidateTag`. Arguments to a cached function become part of its cache key, so pass slugs and other scalars — never whole objects.
- **Ordering is explicit.** `WHERE slug IN (...)` has no ordering guarantee; `getProductsBySlugs` restores the requested order in JS. Curated homepage rows live as slug arrays in `src/lib/home-content.ts`, not as DB flags.

## Environment

Copy `.env.example` to `.env.local`. Required: `DATABASE_URL` (Neon pooled string), `BETTER_AUTH_SECRET` (`openssl rand -base64 32`), `BETTER_AUTH_URL`, `NEXT_PUBLIC_APP_URL`. `drizzle.config.ts` loads `.env.local` first, then `.env`. `.env*` is gitignored except `.env.example`.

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
