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

### Changed
- Node is capped at 22 or 24 (`>=22 <25`), so Vercel and CI stay on the same major version (#36).
- Dependabot branches no longer get a preview deploy or a preview database (#36).

### Fixed
- Signing in on production no longer loops between `/account` and `/sign-in`, and signing out no longer shows pages prefetched while you were signed in. Both now load the next page in full instead of navigating inside the app (#36).
- The daily preview cleanup sweep no longer deletes the database of a preview created while the sweep was running (#40).
