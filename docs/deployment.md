# Deployment runbook

How the store is hosted, how to set it up from nothing, and what to do on the days something changes. The decision behind it is [spec 0001](specs/0001-hosting-environments/index.md).

Every step here is a recommendation you run by hand. Secret values never go into this repo, into any `.env*` file for production, or into a chat with an agent.

## The environments

| | Production | Preview (one per PR) | Local dev |
|---|---|---|---|
| Address | `https://atelier-store.gligadumitru.com` | the PR's Vercel **branch address** (`atelier-store-git-<branch>-…vercel.app`) | `http://localhost:3000` |
| Deploys when | a PR is squash merged to `main` | you push to a branch | `npm run dev` |
| Database | Neon project `atelier-store-prod` | Neon branch `preview/<git branch>` in the dev project, copied from dev `main` | dev `main` |
| Stripe | sandbox "atelier prod", its own key and Dashboard webhook endpoint | dev sandbox, a key for previews only, webhooks only while you run `stripe listen` | dev sandbox, your own key, `stripe listen` |
| Who can open it | anyone | members of the Vercel team, plus automation with the bypass header | you |

Facts worth knowing:

- Functions run in `fra1` (Frankfurt), next to Neon's `aws-eu-central-1`. Set in `vercel.json`.
- Vercel builds on Node 24.x, the same major as CI. Change both together.
- Every Vercel build runs `npm run db:migrate && npm run build` (`vercel.json`). A failed migration fails the build, and the deployment already live keeps serving.
- Dependabot branches get no preview (the `ignoreCommand` in `vercel.json`), so they use no Neon branch.
- A preview works only on its branch address. A deployment's own address, or `atelier-store-…vercel.app` for production, fails sign in by design.
- The dev project holds at most 10 branches: `main`, `ci`, `verify-orders-schema` and the previews. At the cap a new preview build fails at import because it gets no `DATABASE_URL`. Close a PR, or let the cleanup run.

## Environment variables

Names only. In Vercel, store every variable as the **Secret** type (it can't be read back after saving). The one exception is `NEXT_PUBLIC_APP_URL`, which is **Config**: it is built into the browser bundle, so it is public anyway. Scope each production value to **Production** only and each preview value to **Preview** only. No value is ever shared between environments.

| Variable | Production | Preview | Local dev (`.env.local`) |
|---|---|---|---|
| `DATABASE_URL` | prod project, pooled host · Secret | written per branch by the Neon integration | dev `main` |
| `DATABASE_URL_UNPOOLED` | prod project, direct host · Secret | written by the Neon integration | optional |
| `MIGRATE_EXPECT_HOST` | the prod **direct** host (no `-pooler` in it) | not set | not set |
| `BETTER_AUTH_SECRET` | its own 32 byte value · Secret | its own 32 byte value · Secret | your own value |
| `BETTER_AUTH_URL` | `https://atelier-store.gligadumitru.com` | **not set** (derived from `VERCEL_BRANCH_URL`) | `http://localhost:3000` |
| `NEXT_PUBLIC_APP_URL` | `https://atelier-store.gligadumitru.com` | **not set** (derived at build) | `http://localhost:3000` |
| `STRIPE_SECRET_KEY` | prod sandbox `rk_test_…` · Secret | dev sandbox `rk_test_…`, a key only previews use · Secret | your dev key |
| `STRIPE_WEBHOOK_SECRET` | prod endpoint `whsec_…` · Secret | the dev `stripe listen` secret · Secret | the same `stripe listen` secret |

Make each `BETTER_AUTH_SECRET` with `openssl rand -base64 32`. Vercel's own system variables (`VERCEL_ENV`, `VERCEL_BRANCH_URL`, `VERCEL_AUTOMATION_BYPASS_SECRET`) need nothing from you.

GitHub Actions needs the secret `NEON_API_KEY` and the variable `NEON_DEV_PROJECT_ID` (the dev project, never prod) for the preview cleanup workflow. CI's `DATABASE_URL` secret points at the dev project's `ci` branch.

## First time setup

You only do this once. The order matters: production's database, variables and domain must exist before the first merge to `main`, because that merge builds production.

### 1. Vercel project and previews

1. Import the GitHub repo into Vercel. Production branch `main`, Node 24.x.
2. Deployment Protection: Vercel Authentication on for previews (Standard). Generate Protection Bypass for Automation. Keep fork protection on.
3. Install the Neon integration (Vercel managed), link it to the **dev** project, and let it create a database branch for **Preview only**. Check that it wrote no Production or Development `DATABASE_URL`.
4. Add the Preview variables from the table above.
5. Push a branch and open a PR. The preview should migrate `preview/<branch>`, show the catalogue, and let you sign in on its branch address.

### 2. Production database

1. In the Neon console, create the project `atelier-store-prod`: AWS Frankfurt (`aws-eu-central-1`), Postgres 18.
2. Copy its pooled and direct connection strings. Keep them out of any file.
3. From your machine, migrate once, passing everything inline:

   ```sh
   DATABASE_URL='<prod pooled>' \
   DATABASE_URL_UNPOOLED='<prod direct>' \
   MIGRATE_EXPECT_HOST='<prod direct host>' \
   npm run db:migrate
   ```

   Read the host it prints. It must be the prod project's direct host. If `MIGRATE_EXPECT_HOST` doesn't match, the wrapper refuses before it connects, which is the safe outcome.
4. Seed the catalogue once, again inline:

   ```sh
   DATABASE_URL='<prod pooled>' npm run db:seed
   ```

   Inline values win over `.env.local`, because `dotenv` never overrides a variable that is already set. Still, check the variable name is spelled right: a typo falls back to your dev database.
5. Clear your shell history of those lines if your shell keeps it (`history -d`, or start the line with a space when `HIST_IGNORE_SPACE` is on).

### 3. Production variables and domain

1. In Vercel, add every Production variable from the table, each scoped to **Production** only, all as Secret except `NEXT_PUBLIC_APP_URL` (Config).
2. Settings → Domains: add `atelier-store.gligadumitru.com` and assign it to Production. Vercel DNS already serves `gligadumitru.com`, so the record and the HTTPS certificate are set up for you.

### 4. Production Stripe

1. In Stripe, create a new sandbox called "atelier prod".
2. Create a restricted key there with **Checkout Sessions: Write** (the only API the app calls). Store it as Production `STRIPE_SECRET_KEY`.
3. Workbench → Webhooks → add an endpoint:
   - URL `https://atelier-store.gligadumitru.com/api/stripe/webhook`
   - API version `2026-11-18.endive`, the one pinned in `src/lib/stripe.ts`
   - exactly these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`
4. Copy the endpoint's signing secret and store it as Production `STRIPE_WEBHOOK_SECRET`.

### 5. First deploy

1. Merge the PR. Watch the production build in Vercel. Its log shows `Migrating the database on [REDACTED]`: Vercel masks the host because it is also the Secret value of `MIGRATE_EXPECT_HOST`. The next line, `Migrations are up to date`, is the proof, because the guard lets the migration run only when the host equals `MIGRATE_EXPECT_HOST`.
2. Open `https://atelier-store.gligadumitru.com`, sign up, and grant yourself admin:

   ```sh
   DATABASE_URL='<prod pooled>' npm run auth:set-role -- <your email> admin
   ```

   This also ends your sessions, so sign in again.
3. Buy something with test card `4242 4242 4242 4242`. The order should show **paid** in `/account/orders`, and the Stripe endpoint should show a `200` delivery.
4. In the Neon console, the dev project should show no connections from production, and the prod project should show the traffic.

## Day to day

### Migrations

- Every migration runs through `npm run db:migrate` (`src/db/migrate.ts`): one advisory lock, one host guard. Never run `drizzle-kit migrate` directly, and never `db:push` against production.
- **Expand, then contract.** A migration runs while the old code still serves, and a rollback restores code but never schema. So add a nullable column or a new table first, ship the code that uses it, and only drop or rename in a later PR once no deployed code uses the old shape.
- **Unmerged migrations stay off dev `main`.** Try them on a throwaway Neon branch (your PR's preview is one). Drizzle compares only against the newest applied migration's timestamp, so an unmerged migration on dev `main` would make later branches skip an older PR's migration without a word.
- A build that waits more than 5 minutes for another migration, or a statement that waits more than 10 seconds on a table lock, fails with "waited for another migration or a table lock; redeploy". Redeploy, ideally when traffic is quieter.

### Webhooks on a preview

Previews have no Stripe endpoint. When you want a preview order to reach `paid`, forward events to it:

```sh
stripe listen \
  --forward-to 'https://<branch address>/api/stripe/webhook' \
  -H 'x-vercel-protection-bypass: <VERCEL_AUTOMATION_BYPASS_SECRET>' \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired
```

The bypass secret is in Vercel → Settings → Deployment Protection. The preview's `STRIPE_WEBHOOK_SECRET` is the signing secret `stripe listen` prints, and it stays the same only for one Stripe CLI login: if you log in again, update the Preview variable and redeploy. Every listener hears every dev sandbox event; a preview acknowledges and ignores orders it doesn't have. Without forwarding, a preview order stops at `processing`.

### Preview database cleanup

`.github/workflows/preview-db-cleanup.yml` deletes `preview/<branch>` when the PR closes or merges, or when the Git branch is deleted. A daily sweep (03:17 UTC) deletes any `preview/*` branch whose Git branch is gone. You can run the sweep yourself from Actions → Preview DB cleanup → Run workflow. Without `NEON_API_KEY` it skips with a warning and deletes nothing.

Closing a PR without merging deletes its preview database too, even when the Git branch stays. If you reopen the PR or push again, the preview starts over on a fresh copy of dev `main`, so any test data from before (accounts, orders) is gone. This is deliberate: preview data is disposable, and the free plan's 10 branch limit needs the slot back.

### Rollback

Vercel → Deployments → pick the last good production deployment → **Instant Rollback**. It switches code only. The schema stays where it is, which is safe as long as every migration followed expand then contract. To undo a schema change, write a new migration and ship it; never edit an applied one.

To undo data damage, Neon can restore the prod branch to a point in time. On the free plan the window is 6 hours, so act quickly.

### Secret audit

Secret values can't be read back, so audit by scope, not by value:

- Vercel → Settings → Environment Variables: every production variable targets Production only, every preview secret targets Preview only, and nothing targets all environments.
- The production `DATABASE_URL` host belongs to the prod project (check the Neon console; the build log masks the host, but a production build that migrated at all passed the `MIGRATE_EXPECT_HOST` guard).
- The Neon integration wrote nothing into Production.
- Nothing secret is committed: `.env.example` holds placeholders only.

To rotate `BETTER_AUTH_SECRET`, use `BETTER_AUTH_SECRETS` (see `AGENTS.md`, Secret handling). Rotation signs everyone out. To rotate a Stripe key or webhook secret, roll it in Stripe, update the Vercel variable, and redeploy.

### Changing the domain

1. Add the new domain in Vercel → Domains and assign it to Production.
2. Set `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` to the new address, then redeploy (the public one is inlined at build).
3. Move the Stripe webhook endpoint URL to the new address.
4. Keep the old domain as a redirect to the new one, or remove it.

## Going live with real money

Production is a demo until all of these are done. Vercel Hobby is for non commercial use only, so it must not take real payments.

1. Move the Vercel project to **Pro**.
2. Move `atelier-store-prod` to a paid Neon plan (a longer restore window, no scale to zero on the first visit).
3. In Stripe's **live** mode, create a restricted key with Checkout Sessions: Write, and a webhook endpoint with the same URL, the same four events, and an API version equal to `src/lib/stripe.ts`.
4. Replace Production `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` with the live values, then redeploy.
5. Make one real low value purchase, check it ends `paid`, then refund it in Stripe.
