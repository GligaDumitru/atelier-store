# 0003. Rationale: error pages and monitoring

The decision record behind [index.md](index.md). `/develop` builds from `index.md`; this file explains why.

## Context

The store is live on Vercel (spec 0001) and takes real Stripe payments, yet nothing tells a person when it breaks. There is no `not-found.tsx`, `error.tsx` or `global-error.tsx`, so a missing product or a crashed render shows the framework's default page. The only signal is about 20 `console` calls, and Vercel Hobby keeps runtime logs only briefly. Log drains (streaming logs to another service) and custom metrics both need a paid plan.

Two failures matter more than the rest because money is involved. The Stripe webhook is the only writer of `paid`. When it returns 500, Stripe retries for days, but no one knows confirmations are failing. An order flagged `needs_review` (a payment that doesn't match its order) keeps its stock held and waits for a person, but today that person learns about it only by reading `/admin/stock` or the logs. The current log line for it is also written inside the database transaction, so it can describe a change that then rolls back.

The log calls hand whole values to `console.error`: error objects, Stripe "facts", positional ids. Nothing stops a future change from logging a session object, an email address or a header. Once logs or error reports go to an outside service, that becomes a data leak rather than a local mess.

Constraints: the owner works alone, wants to pay nothing, and runs Vercel Hobby and Neon's free plan. Neon scales to zero (its compute sleeps when idle), so anything that queries the database on a timer burns free compute hours. Next 16 has `onRequestError` in `instrumentation.ts`, error boundaries with a `retry()` prop, and a `digest` on server errors that matches the server log.

## Options considered

### Option 1: Sentry free Developer plan, own account, plus an allowlist logger

The official `@sentry/nextjs` SDK hooks into Next's `onRequestError` and the browser. Errors only, no replay or tracing. Alert rules email the owner, an uptime monitor checks the home page, and app code logs only through a small helper that forwards errors and warnings.

**Pros**:
- Covers the whole "done when" list: server and browser errors with release tracking, email alerts, uptime, source mapped stacks.
- First class Next.js App Router support, maintained by Sentry, with a same origin tunnel built in.
- Free with no card, so it can't be upgraded into a bill by accident.
- Alerts route on an `event` tag, so "needs review" and "webhook failed" are plain rules, not code.

**Cons**:
- A new outside service holds technical data about the store.
- The free monthly event cap can be used up by a looping bug, and previews share it.
- One user only, and alert emails are throttled to one per 5 minutes per issue.
- `withSentryConfig` wraps the build, so framework upgrades must move the SDK too.

### Option 2: Vercel built ins only

Keep logs in Vercel, add the error pages, and read the dashboard when something seems wrong.

**Pros**:
- No new service and no new data processor.
- Nothing to configure.

**Cons**:
- On Hobby, logs are kept only briefly and there are no alerts, so a failed webhook at night is gone by morning.
- No browser errors and no source mapped stacks.
- Fails most of the scope's "done when" list.

### Option 3: Rollbar free tier plus a separate uptime tool

Rollbar for errors (also on the Vercel Marketplace), and Checkly or a similar free uptime checker.

**Pros**:
- A generous free tier for errors.
- Checkly can script a real browse, not just one page load.

**Cons**:
- Thinner support for the Next.js App Router (no first party `onRequestError` and tunnel setup), so more hand wiring.
- Two accounts and two alert setups for a solo owner.

### Option 4: Home made alerts through a transactional email provider

Keep `console` logs, and send emails from the app (for example through Resend) for webhook failures and `needs_review`.

**Pros**:
- Full control over the alert content, and personal data never leaves for an error tracker.

**Cons**:
- Adds an email provider and a key just for alerts, and still gives no error tracking, no browser errors and no uptime.
- Alert code itself can fail inside the very path that is failing (the webhook), with nothing watching it.

## Rationale

The forces are a solo owner, zero budget, and a money path (webhook, `needs_review`) that must reach a person. Option 2 can't alert at all on Hobby, so it fails the core need. Option 4 builds alerting for two events and still leaves render and browser errors invisible. That's the most code for the least coverage, and its alerts run in the same process that's failing. Option 3 works, but needs two accounts and more hand wiring on a framework version where the integration details matter.

Sentry's free plan covers errors, alerts and one uptime check in one account. Its SDK is built around the same hooks Next 16 exposes (`onRequestError`, the client instrumentation file), so the integration is mostly configuration. The engineer asked first for the Marketplace install, then for nothing that costs money. An own account on the free plan meets that more safely than a Marketplace install, which ties billing to the Vercel team.

The logger is part of the decision, not a detail. Once errors leave for a third party, the risk moves from "messy logs" to "personal data in someone else's system". An allowlist enforced by a test is the only rule that survives future changes; a scrubber alone can't know every new field name. The other choices follow the free plan's limits: errors only (no replay, no tracing), previews report but never alert, an uptime check on `/robots.txt`, which needs no database, so Neon can sleep (it first checked the home page, but that cache goes stale after a minute, so the 5 minute checks kept querying the database), and no duplicate reporting from the error boundaries.

Calls made in writing, with the runner up:
- **Digest as a tag set in `onRequestError`**, so a shopper's reference code is searchable. Runner up: rely on whatever the SDK records by default, which isn't guaranteed to be searchable.
- **One Sentry issue per `needs_review` order** (fingerprint by order id) with a "new issue" alert, so each order emails exactly once. Runner up: one shared issue, which would email only for the first order within the action interval.
- **Webhook failures alert on every event, at the 5 minute action interval** (Sentry's shortest), the closest match to "every failure, at once". Runner up: a 3 in 1 hour threshold, which the engineer declined.
- **The `needs_review` event is emitted after commit**, by the caller of `applyCheckoutEvent` and only after the guarded update in `recordCompletedSession` returns a row, so an alert never describes a change that rolled back or an update that changed nothing because another writer got there first. Runner up: keep it at the current log sites, which can fire for a rolled back transaction.
- **Verify with a temporary throw on a throwaway preview**, not a permanent test route. A route that crashes on demand would be public attack surface. Runner up: an admin only `/admin/monitoring-test` page.
- **No new state and no table for alerts.** Sentry is the alert ledger. Runner up: an `alerts` table, which is extra schema for no new decision.
- **The error view reports browser errors itself, and only those** (amended 2026-12-10 after `/debug`). The first version assumed the browser SDK would see every browser error. It doesn't: in production Next passes an error caught by a custom error boundary only to `console.error`, and the SDK neither hooks that nor captures the console. Sentry's own Next.js guide says the same and calls `captureException` in the boundary. Reporting only errors without a digest keeps one event for each place an error happens, because a digest marks a server error `onRequestError` already sent. Runner up: report every caught error, which would send each server error twice and spend the free quota.
- **A client component that crashes on both sides sends two events, and that is accepted** (amended 2026-12-10 after `/check verify` and `/debug`). The verify run showed a `node` and a `javascript` event for one such crash (a client component inside Suspense on a dynamic page), which Sentry grouped as one issue that time; grouping is not guaranteed. React retries a server failed Suspense boundary in the browser, and the retry's error carries no link to the server one. Runner up: read React's `data-dgst` marker on the error page to show the reference and tag the browser event, which still sends two events and depends on React's HTML format. Skipping the browser report when a marker exists was rejected, because it could hide an unrelated browser error.
- **No location from the IP** (amended 2026-12-10 after `/check verify`). Sentry stored no IP but did store a city and country worked out from it. The owner turns on "Prevent Storing of IP Addresses" in the Sentry project. That is expected to drop the location too, but this is unconfirmed until an event sent afterwards shows none; if it doesn't, a Sentry data scrubbing rule for the location is the fallback. The location isn't needed to debug. Runner up: keep a coarse location as technical data.
- **AC-1 accepts a 200 with `noindex` for `notFound()` inside a page** (amended 2026-12-10 after `/check verify`). The preview returned 200 for `/no-such-page` (matched `/[category]`) and 404 for `/no/such/deep/page` (matched `/_not-found`); production behaves the same. With Cache Components the prerendered shell starts the response, so a check inside the page can't change the status, and `dynamicParams = false` isn't available. `ensureStatic = 'navigation'` fails because the header reads the cart cookie. Runner up: a slug check in `src/proxy.ts`, kept as an optional Follow-up because it adds a lookup to every catalogue request and still can't cover the session based checks.
