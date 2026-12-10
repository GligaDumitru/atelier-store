# Atelier Store

An online clothing store: a catalogue with categories and stock, a cart, Stripe Checkout for signed in shoppers, order history, and an admin area for products and stock. Built with Next.js (App Router), TypeScript, Tailwind, Better Auth, Drizzle ORM and Neon Postgres, hosted on Vercel.

This page takes you from a fresh clone to a running store with passing tests. For how the code is put together, read [`AGENTS.md`](./AGENTS.md).

## What you need

- **Node 24.** The repo carries an `.nvmrc`, so `nvm use` (or `fnm use`) picks it up. Node 22 also works; CI and Vercel run 24.
- **npm**, which comes with Node.
- **A Neon account** with access to the store's dev project, for your database.
- **The [Stripe CLI](https://docs.stripe.com/stripe-cli)**, logged in to the dev sandbox, so payments can reach your machine.

## Setup

### 1. Install

```sh
npm ci
```

This also installs the git hooks (see [Formatting and commit hooks](#formatting-and-commit-hooks)).

We recommend telling git to skip the one big formatting commit when you run `git blame`:

```sh
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

### 2. Environment variables

Copy the example file and fill it in by hand:

```sh
cp .env.example .env.local
```

`.env.local` is gitignored and wins over `.env`. Never commit a real value, and never reuse a value from another environment.

| Variable | What it is for |
|---|---|
| `DATABASE_URL` | Your Neon branch's **pooled** connection string (step 3). |
| `BETTER_AUTH_SECRET` | Signs auth tokens. Make your own with `openssl rand -base64 32`. |
| `BETTER_AUTH_URL` | Where the app runs: `http://localhost:3000`. |
| `NEXT_PUBLIC_APP_URL` | The same address, for the browser: `http://localhost:3000`. |
| `STRIPE_SECRET_KEY` | A dev sandbox restricted key (`rk_test_…`). Only read when someone checks out. |
| `STRIPE_WEBHOOK_SECRET` | The `whsec_…` value `stripe listen` prints (step 4). |

`DATABASE_URL_UNPOOLED` (the direct host) is optional locally. The full list, per environment, is in [`docs/deployment.md`](./docs/deployment.md#environment-variables).

### 3. Database

We recommend your own Neon branch, so your experiments never touch anyone else's data:

1. In the Neon console, open the store's **dev** project (never the production one) and create a branch from `main`, for example `dev/<your name>`.
2. Copy its pooled connection string into `DATABASE_URL`.
3. Bring it up to date and load the catalogue:

   ```sh
   npm run db:migrate
   npm run db:seed
   ```

Both are safe to run again. `db:migrate` is the only way to apply migrations; never call `drizzle-kit migrate` yourself. The dev project holds at most 10 branches, shared with CI and every open PR's preview, so delete yours when you are done with it.

### 4. Run it

```sh
npm run dev
```

The store is at <http://localhost:3000>. To take a test payment, forward Stripe's events in a second terminal, and put the signing secret it prints in `STRIPE_WEBHOOK_SECRET`:

```sh
stripe listen --forward-to localhost:3000/api/stripe/webhook
```

Without it, a paid order stops at "processing", because only the webhook marks an order paid. The card `4242 4242 4242 4242` with any future date works in the sandbox.

To open the admin area, sign up in the store, then make yourself an admin:

```sh
npm run auth:set-role -- you@example.com admin
```

## Tests and checks

| Command | What it does |
|---|---|
| `npm run test` | Unit tests (Vitest). No database needed. |
| `RUN_DB_TESTS=1 npm run test` | Also runs the database tests. They create and delete their own users and a test product, so point `DATABASE_URL` at a **dev branch, never production**. |
| `npm run lint` | ESLint. |
| `npm run typecheck` | Generates route types, then runs `tsc`. |
| `npm run format:check` | Fails if any file is not formatted. `npm run format` fixes them. |
| `npm audit --audit-level=high` | The same audit gate CI runs. |
| `npm run build` | Production build. Needs a database, because catalogue pages are prerendered. |

Every pull request runs one required CI job, **Lint, typecheck, test, build**: format check, audit, lint, typecheck and unit tests, then the database tests and the build when the repository has a `DATABASE_URL` secret. CodeQL and a Claude review run alongside. `main` only takes squash merged PRs with every check green and every review thread resolved. Branch names and PR titles follow Conventional Commits; see [`AGENTS.md`](./AGENTS.md#branches-commits-and-pr-titles).

## Formatting and commit hooks

Prettier formats the code, sorts Tailwind classes and groups imports (Node built ins, packages, `@/` aliases, then relative paths). Markdown is left alone.

- On every commit, a [lefthook](https://lefthook.dev) hook runs `eslint --fix` and then Prettier on your **staged** files only, and stages the result. Run `npx lefthook install` if the hooks are ever missing.
- `git commit --no-verify` skips the hook, but CI's format check still catches it.
- In VS Code, accept the recommended extensions. Saving then formats with the repo's own Prettier, so run `npm ci` first. The workspace settings turn off VS Code's own Organize Imports here, because it would fight the import order.

## More reading

- [`AGENTS.md`](./AGENTS.md): architecture, conventions and every command, written for people and coding agents alike.
- [`docs/deployment.md`](./docs/deployment.md): environments, variables, migrations, rollback and going live.
- [`docs/security/advisories.md`](./docs/security/advisories.md): known dependency advisories and what to do when the audit fails.
- [`docs/scope/`](./docs/scope/): what is built and what comes next.
