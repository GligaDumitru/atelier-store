# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Hosting on Vercel (spec 0001, #36). Merging a PR to `main` deploys production on the custom domain, with its own Neon project, its own Stripe sandbox and webhook endpoint, and no secret shared with any other environment. Every pushed branch gets a preview on its own Neon database branch, copied from dev. Functions run in Frankfurt (`fra1`), next to the database.
- `npm run db:migrate` now runs a guarded wrapper (`src/db/migrate.ts`) instead of plain drizzle-kit. Every Vercel build migrates before it builds, so a failed migration fails the build and the live site keeps serving. Only one migration runs at a time, and production refuses to migrate any database host but its own (`MIGRATE_EXPECT_HOST`).
- Previews work on their branch address without setting the site address by hand. Production still needs its address set and never falls back to a `vercel.app` address (#36).
- A cleanup workflow deletes a preview's database branch when its PR closes or merges, when its Git branch is deleted, and in a daily sweep. It only ever touches preview branches the Vercel integration created (#36).
- A deployment runbook, `docs/deployment.md`: environments, variables, first time setup, migrations ("expand then contract"), webhooks on a preview, rollback, secret audit, changing the domain, and going live with real money (#36, #37).
- Tests for the deploy config, the preview cleanup rules, the migration wrapper and the site address rules (#39).
- Branded error and not found pages (spec 0003, #45). An unknown address, product or category, `/admin` for a customer, or someone else's order shows "We couldn't find that page" inside the site header and footer, with links home and to search. A crash shows "Something went wrong on our side" with Try again, Go home and a reference code, and never the error's message or stack. A crash in the root layout gets the same page with the store's own fonts and colours.
- Error reporting to Sentry on production and previews (spec 0003, #45). Server and browser errors arrive with the commit as their release and a stack trace mapped to the source. Browser reports go through the store's own `/monitoring` address. The reference code on the error page is the event's `digest` tag, so a shopper's support message leads straight to its event. Local dev, tests and a deploy without `NEXT_PUBLIC_SENTRY_DSN` send nothing, and the build still passes without a Sentry token.
- One server logger, `src/lib/log.ts` (spec 0003, #49). Each event is one JSON line with a stable name such as `checkout.start_failed` or `stripe_webhook.no_order_id`, so you search logs by that name instead of the old `[checkout]` and `[stripe-webhook]` prefixes. Warnings and errors also go to Sentry. A Sentry outage can't fail a checkout or a webhook.
- Alerts for problems with money (spec 0003, #50). An order flagged `needs_review` and a failing Stripe webhook (`stripe_webhook.failed`) are reported only after the change is stored, and each flagged order is its own Sentry issue. A missing or invalid webhook signature sends a `stripe_webhook.bad_signature` warning. Three Sentry alert rules email you about production only, and an uptime monitor checks the store every 5 minutes.
- A Monitoring section in `docs/deployment.md`: setting up Sentry, its four variables, the alert rules, the uptime monitor, and finding an event from a shopper's reference code (#50).
- A sitemap and robots.txt for search engines. `/sitemap.xml` lists the home page, new arrivals, every category and every product from the cached catalogue, on the configured site address, and refreshes when the catalogue changes. `/robots.txt` points to it and keeps crawlers out of `/admin`, `/account`, `/cart` and `/checkout`.

### Changed
- Node is capped at 22 or 24 (`>=22 <25`), so Vercel and CI stay on the same major version (#36).
- Dependabot branches no longer get a preview deploy or a preview database (#36).
- The "under review" note on `/admin/stock` now names the `order.needs_review` event to search for (#49).

### Fixed
- Signing in on production no longer loops between `/account` and `/sign-in`, and signing out no longer shows pages prefetched while you were signed in. Both now load the next page in full instead of navigating inside the app (#36).
- The daily preview cleanup sweep no longer deletes the database of a preview created while the sweep was running (#40).

### Security
- Reports and logs carry no personal data or secrets (spec 0003, #45, #49). Cookies, auth and signature headers, request bodies, IP addresses and location are removed, query values and the params in a failed database query are replaced with `[redacted]`, and only allowlisted fields such as `orderId` and `reason` get through.
- Session tokens no longer appear in the runtime logs (#51). Better Auth printed whole database errors, whose query params held the session token, on signed in page views. Its messages now go through the allowlist logger with params redacted.
