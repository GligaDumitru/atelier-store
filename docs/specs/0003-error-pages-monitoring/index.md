# 0003. Branded error pages, free Sentry error monitoring, alerts and a safe logger

**Date**: 2026-12-10
**Status**: Accepted

## Summary

The store gets its own 404 and error pages instead of the framework defaults, and every server and browser error is sent to Sentry (an error tracking service) on its free plan, tagged with the exact release that caused it. You get an email when the Stripe webhook fails, when an order is flagged `needs_review`, and when the site stops answering. All server logging goes through one small helper that writes one JSON line per event and drops anything not on an allowlist, so a log line or error report never carries a secret, an email address or card data. Nothing here costs money: it fits Sentry's free Developer plan and Vercel Hobby.

## Rationale

Reasoning, options and the free plan constraints: see [rationale.md](rationale.md).

## Requirements

**User stories**:
- As a shopper, I want a calm, branded page when something breaks or a page doesn't exist, with a way to try again or go home, so I don't think the store is broken for good.
- As the owner, I want every server and browser error in one place, tied to the deploy that caused it and readable as source, so I can fix it without guessing.
- As the owner, I want an email when payment confirmation fails, when an order needs a person to look at it, or when the site is down, so money problems never sit unseen in a log.
- As the owner, I want logs that carry an order id and never a secret or personal detail, so sharing a log or an error report is safe.

**Acceptance criteria**:
- **AC-1**: A URL that matches no route returns HTTP status 404 with a branded not found page inside the site header and footer and a link home. Every `notFound()` the app throws (an unknown product or category, `requireAdmin` for a signed in customer, `requireOwnOrder` for someone else's order) renders the same branded page with `<meta name="robots" content="noindex">`. Its status may stay 200, because with Cache Components the prerendered shell has already been sent when the page's own check runs (Next's documented behaviour, see `loading.md` Status codes).
- **AC-2**: An exception thrown while rendering any page shows a branded error page inside the root layout with a calm message, the reference code (`error.digest`, shown only when present), a Try again button that calls `retry()`, and a link home. In production it never shows the error message or a stack trace.
- **AC-3**: An error in the root layout itself renders `global-error.tsx`: a standalone branded page with its own `<html>` and `<body>`, the store's fonts and colours, and the same content as AC-2.
- **AC-4**: Every server error (page render, route handler, server action, proxy) reaches Sentry through `onRequestError`, tagged with `release` = the deploy's Git commit SHA, `environment` = `VERCEL_ENV`, and a `digest` tag. When the error page shows a reference code, it equals that tag (a client component that crashes on both sides inside Suspense shows none, see AC-5). The stack trace resolves to the original source.
- **AC-5**: Browser errors reach Sentry through the same origin tunnel path `/monitoring`: uncaught ones through the SDK's global handlers, and errors thrown while a client component renders (caught by `error.tsx` or `global-error.tsx`) through the error view, one event per place the error happened, with the same release and environment and a stack trace that resolves to source. A client component inside a Suspense boundary that crashes both on the server and again in the browser sends two events (one `node`, one `javascript`), and its error page shows no reference code. Other placements of such a crash are not verified. Source maps are uploaded at build time and are not served publicly. The browser SDK collects errors only: no session replay and no performance tracing.
- **AC-6**: Reporting is on only when `VERCEL_ENV` is `production` or `preview` and `NEXT_PUBLIC_SENTRY_DSN` is set. Local dev and tests send nothing. A missing DSN never breaks a request or a build, and a missing `SENTRY_AUTH_TOKEN` builds successfully without uploading source maps.
- **AC-7**: In production, every time the Stripe webhook returns 500 (secret not set, Stripe client unavailable, verification failure other than a bad signature, or processing failure), the owner gets an email within minutes carrying the Stripe event id and type and, when known, the order id. A bad or missing signature (400) is recorded in Sentry as a warning and does not email.
- **AC-8**: In production, every order that moves to `needs_review` (from the webhook, from `/checkout/complete`, or from `/checkout/cancel` finding the session already completed) emails the owner once, carrying the order id, the reason and which path flagged it (`webhook`, `checkout_complete` or `checkout_cancel`). The event is sent only after the status change is really stored: after the webhook transaction commits, and in `recordCompletedSession` only when its guarded update matched the order.
- **AC-9**: Previews report errors to Sentry tagged `preview`, but no alert rule ever emails for a preview event.
- **AC-10**: Every server log line goes through `src/lib/log.ts` as one JSON line `{ level, event, ...fields }`. Fields outside a fixed allowlist are dropped, and an error is reduced to its name, message, stack and (for Stripe errors) type, code and request id. No `console` call remains in `src/` outside `src/lib/log.ts` and the CLI scripts in `src/db/`, and a test fails if one is added.
- **AC-11**: No secret, card detail or personal data leaves the app in a report or a log line. Reports carry the Better Auth user id and the order id only. `sendDefaultPii` is off, and the scrubber removes cookies, the `authorization` and `stripe-signature` headers and request bodies, and redacts every query string value. Email, name, shipping address and IP are never sent, and the Sentry project's "Prevent Storing of IP Addresses" setting is on, which is expected to stop Sentry storing a location worked out from the IP. If an event sent after the setting is on still shows a city or country, add a Sentry data scrubbing rule for the location (the app can't remove it, because Sentry adds it on arrival). Whole Stripe objects (sessions, events) are never logged.
- **AC-12**: Next's control flow for `notFound()` and `redirect()` is never reported as an error. Cart and checkout refusals (sold out, price changed, over the order cap) are returned results, not exceptions, so they never reach Sentry.
- **AC-13**: One Sentry uptime monitor checks `https://atelier-store.gligadumitru.com/robots.txt` every 5 minutes and emails the owner when it fails.
- **AC-14**: `docs/deployment.md` gains a monitoring section: creating the free Sentry account and project, each environment's variables (names only), the three alert rules and the uptime monitor exactly as configured, the "Prevent Storing of IP Addresses" project setting, and how to find an event from a shopper's reference code. `.env.example` gains placeholders for the new variables.

## Decision

**Chosen option**: Option 1: Sentry on its free Developer plan (own account, no card), the official `@sentry/nextjs` SDK, Next's own error files, and a small allowlist logger that forwards errors and warnings to Sentry.

Errors flow through Next's `onRequestError` hook and the browser SDK into Sentry; alerts are Sentry issue alert rules that email the owner; the logger is the one place that writes logs or reports from app code.

**Implementation skills**: `sentry-nextjs-sdk` (`getsentry/sentry-agent-skills`, `.claude/skills/sentry-nextjs-sdk/`). Use it for the SDK's file layout and options, but do not run `npx @sentry/wizard`: it writes its own config and turns on replay and tracing, which this spec rules out. Wire the files by hand as the Build plan says.

## Feature design

**Data model sketch**:
No schema change and no migration. Nothing new is stored in PostgreSQL. Alerts are Sentry events, so `orders.status`, `stripe_events` and the stock tables stay exactly as they are.

**State transitions**:
No new states. The feature only observes two existing transitions and emits an event after each is stored:
- `pending` or `processing` ⇒ `needs_review` in `applyCheckoutEvent` (`src/lib/checkout-webhook.ts`, outcome `review`), emitted by the caller after the transaction commits.
- `pending` ⇒ `needs_review` in `recordCompletedSession` (`src/lib/checkout.ts`), emitted inside that function only when the guarded `UPDATE … WHERE status = 'pending'` returned a row (`.returning({ id })`), so a webhook that got there first does not cause a second alert. It has two callers, `/checkout/complete` and `closeCheckout` (reached from `/checkout/cancel`); each passes its path, and the function returns `{ flagged: boolean }`.

**API surface**:
| Surface | Method / kind | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `src/app/not-found.tsx` | page (server) | none | branded 404 rendered with `PageShell` (title "Page not found"), so it has the site header and footer | public | none |
| `src/app/error.tsx` | client error boundary | `error`, `retry` | store name, message, reference code, Try again, home link. It cannot render `SiteHeader` (a server component inside a client boundary), so it shows a plain wordmark link instead. Reports a browser error (one with no digest) to Sentry | public | none (must never throw itself) |
| `src/app/global-error.tsx` | client error boundary | `error`, `retry` | standalone page with own `<html>`/`<body>`; reports a browser error like `error.tsx` | public | none |
| `src/instrumentation.ts` | `register()` + `onRequestError(err, request, context)` | Next's error, request, context | Sentry event with `digest`, `routeType` tags | server only | Sentry unreachable: dropped silently |
| `src/instrumentation-client.ts` | browser init | env from build | browser Sentry client (errors only) | browser | none |
| `/monitoring` | POST (tunnel rewrite made by `withSentryConfig`) | Sentry envelope | forwarded to Sentry's ingest for this DSN | public (Sentry checks the DSN) | 4xx for a malformed envelope |
| `src/lib/log.ts` | `log.info/warn/error(event, fields?, error?)` | event name, allowlisted fields, optional error | one JSON line; warn ⇒ Sentry message, error ⇒ Sentry exception | server only | never throws |
| `src/lib/monitoring.ts` | pure helpers: `reportingEnabled(env)`, `scrubEvent(event)`, `pickFields(fields)`, `describeError(err)` | env, Sentry event, fields, error | booleans, scrubbed event (or `null` to drop it), allowlisted fields | n/a | none |
| `log.flush(ms)` | async | timeout in ms | resolves when queued reports are sent or the timeout passes | server only | never rejects |
| `recordCompletedSession(order, session, path)` | existing function, changed | adds `path: "checkout_complete" \| "checkout_cancel"` | now returns `{ flagged: boolean }` | n/a | unchanged |

**Page copy** (exact wording; `/develop` may adjust styling, not meaning):
| Page | Heading | Body | Actions |
|---|---|---|---|
| not found | We couldn't find that page | The link may be old, or the item may no longer be in the collection. | Go home (`/`) · Search (`/search`) |
| error and global error | Something went wrong on our side | Please try again. If you were checking out, you were not charged twice and your bag is still saved. Then `Reference: <digest>` on its own line, only when a digest exists. | Try again (`retry()`) · Go home (`/`) |

Event names (the `event` tag alert rules match on): `order.needs_review`, `stripe_webhook.failed`, `stripe_webhook.bad_signature`, plus one per existing log site (for example `checkout.start_failed`, `admin.stock_change_failed`), named after what the current message says.

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| error page | reference code | `error.digest` prop from Next (absent for a browser side error and for a client component that crashes on both sides inside Suspense; then no code is shown) |
| `onRequestError` | `digest` tag | `err.digest` from Next, set on the scope before `Sentry.captureRequestError` |
| every report | `release` | `VERCEL_GIT_COMMIT_SHA` (Vercel system variable at build and runtime); the same value names the source map upload |
| every report | `environment` | `VERCEL_ENV` (`production` / `preview`); unset locally, so reporting is off |
| reporting on or off | enabled flag | `reportingEnabled`: `VERCEL_ENV` in (`production`, `preview`) and `NEXT_PUBLIC_SENTRY_DSN` set |
| browser SDK | DSN, release, environment | `NEXT_PUBLIC_SENTRY_DSN`; `NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA` and `NEXT_PUBLIC_VERCEL_ENV`, which `next.config.ts` inlines from `VERCEL_GIT_COMMIT_SHA` and `VERCEL_ENV` through its `env` block at build time. The browser's `reportingEnabled` reads those two |
| `onRequestError` | `routeType`, `routePath` tags | the `context` argument (`routeType`) and `request.path` (query values redacted by `scrubEvent`) |
| `onRequestError` | user id | none: render and route errors carry no user id (the hook has no session, and the logger never reads one) |
| logger events | `event` tag | the first argument of `log.warn` / `log.error` |
| `order.needs_review` | order id, reason, path | webhook: `orderId` plus the new `reason` (`transition.reason` from `planTransition`) on `applyCheckoutEvent`'s `review` result, path `webhook`; `recordCompletedSession`: `order.id`, reason `"completed session does not match order"`, path from its caller (`checkout_complete` or `checkout_cancel`) |
| `order.needs_review` | user id | webhook: add `userId` (the locked order row's `user_id`) to the `review` result; `recordCompletedSession`: `order.userId`. Never a session read inside the logger |
| `stripe_webhook.failed` | event id, type, order id | `event.id`, `event.type` from the verified event; order id from `metadata.order_id` when the event parsed, else omitted. Before verification (secret missing, client unavailable) only the failure kind is sent |
| `stripe_webhook.failed` | fingerprint | `["stripe_webhook.failed", event.type or "unverified"]` |
| `order.needs_review` | fingerprint | `["order.needs_review", orderId]` |
| `stripe_webhook.bad_signature` | nothing personal | fixed message only; no header or body |
| alerts | recipient | the owner's Sentry account email, set in the alert rule (Sentry UI), never in code |
| uptime monitor | URL, interval | `https://atelier-store.gligadumitru.com/robots.txt` (spec 0001), 5 minutes, configured in Sentry UI |
| source map upload | org, project, token | `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` (build time only) |

**Key invariants**:
- App code never calls `console` or `Sentry.*` directly; it calls `log`. Only `src/lib/log.ts`, the two instrumentation files, the error boundaries (no direct calls needed, see below) and `src/db/` CLI scripts are exempt.
- The logger never throws and never awaits the network inside a request path beyond what the SDK schedules; a Sentry outage can't fail a checkout or a webhook.
- A field reaches a log line or a report only if its key is on the allowlist: `orderId`, `userId`, `eventId`, `eventType`, `sessionId`, `paymentIntentId`, `productId`, `slug`, `reason`, `status`, `outcome`, `path`, `digest`, `count`. Adding a key is a code change with a test. A Stripe error's `type`, `code` and `requestId` appear only inside `describeError`'s output for that error, never as top level fields.
- `scrubEvent` rules, applied to every server and browser event:
  | Part of the event | Rule |
  |---|---|
  | `user` | cut down to `{ id }`; anything else removed |
  | `request.cookies`, `request.data` | removed |
  | `request.headers` | `authorization`, `cookie`, `stripe-signature` removed |
  | `request.url`, `request.query_string` | every query value becomes `[redacted]` |
  | breadcrumbs | URLs get the same query redaction; `console` breadcrumbs dropped |
  | `server_name`, `user.ip_address` | removed |
  | digest starting with `NEXT_REDIRECT` or `NEXT_HTTP_ERROR_FALLBACK` | the whole event is dropped (`return null`), backing up the SDK's own filter for AC-12 |
- On the money paths (the webhook's 500 and 400 returns, and wherever `order.needs_review` is emitted), the code awaits `log.flush(2000)` before returning, so Vercel doesn't freeze the function before the report is sent. Every emit sits inside the logger's own try/catch: a logger or Sentry fault never turns a stored 200 into a 500.
- Code that calls `log.error` for a failure returns a result and never rethrows it; code that rethrows doesn't log. One failure, one event.
- Sentry loads only when `process.env.NEXT_RUNTIME === "nodejs"` (the proxy runs on Node in Next 16); there is no edge config.
- `order.needs_review` is emitted once per stored transition, never from inside an open transaction.
- Every webhook 500 path calls `log.error("stripe_webhook.failed", …)` before returning.
- The error boundaries report only browser errors, once for each place an error happens. In production Next's `onCaughtError` passes an error caught by `error.tsx` or `global-error.tsx` only to `console.error`, so the browser SDK's global handlers never see it. The shared error view therefore calls `Sentry.captureException` when the error has no digest. An error with a digest came from the server and `onRequestError` already reported it, so the view skips it, which avoids duplicate events against the free quota. `tests/monitoring-config.test.ts` pins this and fails if Next's production handling changes (amended 2026-12-10 after `/debug`). The details that rule rests on:
  - **Where the digest comes from.** Next sets `digest` when it processes an error on the server, so the shopper's reference code and the `onRequestError` tag match. A browser error has none: a throw in a client component's render or effect, a failed fetch of page data during navigation, and a thrown value that isn't an `Error` all reach the view without a digest, and all are reported. App code never sets `digest` on its own errors, because that would hide them from Sentry.
  - **Control flow stays quiet (AC-12).** `scrubEvent` drops `notFound()` and `redirect()` by their digest tag, and the view's events carry no digest tag, so that filter doesn't cover them. They stay quiet anyway: Next's `onCaughtError` returns early for router errors before any boundary renders them, and they carry a digest, so the view would skip them too.
  - **Try again.** Each failed retry throws a new error, so it sends a new event: one event per failed attempt. A shopper clicking a few times costs a few events, which the free quota absorbs. Sentry's default Dedupe drops only identical consecutive events.
  - **Root layout errors.** `src/instrumentation-client.ts` runs before the page becomes interactive, so the SDK is ready when `global-error.tsx` renders its view. With reporting off (local dev, no DSN) there is no client and `captureException` sends nothing.
  - **A client component that crashes on both sides.** Verified case: a client component that always throws, inside `<Suspense>`, on a dynamic page. On the server, React marks the failed Suspense boundary in the HTML (`data-dgst`) and `onRequestError` reports the error. In the browser, React renders that boundary again instead of using the server's error, and a second crash is a new error with no digest, so the view reports it too. That is two real failures, one per place. The verify run saw Sentry group them as one issue, but grouping can differ between a `node` and a `javascript` stack, so nothing relies on the alert firing only once. The page shows no reference code, because the digest stays on React's internal hydration error. This is accepted (amended 2026-12-10 after `/check verify` and `/debug`). A crash that only happens on the server, the usual case, recovers in the browser and sends one event. A crash outside any Suspense boundary is not verified; Next may then render the error page on the server, with a reference code.
  - **No console capture.** The SDK's console capture integration is not a default and is not added, so an error the view reports is not sent a second time from `console.error`.
- `src/proxy.ts`'s matcher never covers `/monitoring`.

**Security model**:
- Sentry holds technical data only: stack traces, route, release, environment, user id, order id, Stripe ids. No email, name, address, IP, location worked out from the IP, cookie, auth header, signature header or request body (AC-11). Card data never reaches the app at all (Stripe Checkout is hosted), and the logger refuses whole Stripe objects by construction (allowlisted fields only).
- The error pages show only Next's generic message and the digest in production. Next already strips server error messages from the client.
- `/monitoring` is public by necessity (browsers post to it). It only forwards to the project named by the DSN, and the DSN is public by design. Abuse can only burn the free quota; Sentry's spike protection and inbound filters limit that, and feature 8 (security headers and firewall) can rate limit the path.
- `SENTRY_AUTH_TOKEN` is a build time secret with only the scopes for uploading source maps, stored as a Vercel Secret, separate per environment where both need it.
- PCI scope is unchanged: no card data is handled. Personal data scope shrinks (logs used to get whatever `console.error` was handed).

**Configuration required**:
- `NEXT_PUBLIC_SENTRY_DSN`: where reports go. Public by design; set for Production and Preview (Config type is fine).
- `SENTRY_AUTH_TOKEN`: build time token to upload source maps (Secret type). Optional: without it the build passes and maps aren't uploaded.
- `SENTRY_ORG`, `SENTRY_PROJECT`: names the Sentry org and project for the upload (Config type).
- Prerequisite (owner step): a free Sentry account on the Developer plan, one project for the Next.js platform, three alert rules and one uptime monitor as listed in Build plan step 4.

**Critical test scenarios**:
- Happy path: on a throwaway preview with a temporary `throw` in one page, the branded error page shows a reference code, and that code finds the event in Sentry tagged `preview` with the commit SHA and a source mapped stack; verifies **AC-2**, **AC-4**, **AC-6**, **AC-9**.
- Browser path: a temporary client side throw on that preview (one from a click handler, which is uncaught, and one while a client component renders, which `error.tsx` catches) each reach Sentry through `/monitoring` once per throw with a source mapped stack, and `/_next/static/**/*.map` is not served (Vercel answers 403 or 404); verifies **AC-5**.
- Not found: `/no/such/page` (matches no route) returns 404 with the branded page; `/no-such-page`, `/products/no-such-slug`, and `/admin` as a signed in customer render the branded page with `noindex`; verifies **AC-1**.
- Needs review: `tests/checkout.db.test.ts` style test drives a mismatched completion and a review webhook event, and asserts exactly one `order.needs_review` call per order, made after commit, and none when the guarded update matched nothing; verifies **AC-8**.
- Webhook failure: route test forces `applyCheckoutEvent` to throw and asserts a 500 plus one `stripe_webhook.failed` with event id and type; a bad signature gives 400 plus one `stripe_webhook.bad_signature` warning; verifies **AC-7**.
- Redaction: unit tests feed `scrubEvent` an event with cookies, `authorization`, `stripe-signature`, a body, an email in `user`, and `?token=abc`, and assert all are removed or redacted; `pickFields` drops `email`, `address`, `session`; verifies **AC-10**, **AC-11**.
- Quiet control flow: `notFound()` and `redirect()` thrown in a server action produce no report; verifies **AC-12**.
- Guard: a test scans `src/` and fails on any `console.` outside the allowed files; a config test asserts the proxy matcher excludes `/monitoring` and `withSentryConfig` sets `tunnelRoute: "/monitoring"` and deletes source maps after upload; verifies **AC-10**, **AC-5**.
- Gate: `reportingEnabled` is false for no `VERCEL_ENV`, `development`, or a missing DSN; verifies **AC-6**.

## Build plan

Tracer Bullet: the first slice runs one error end to end from the app into Sentry on a real preview, then each slice thickens it. Three PRs (A, B, C), each through the protected `main` flow with code, tests and docs.

1. **Owner step:** create the free Sentry account (Developer plan, no card), a Next.js project, and an auth token limited to source map upload. Add `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT` (Production and Preview) and `SENTRY_AUTH_TOKEN` (Secret) in Vercel. In the Sentry project's Security & Privacy settings, turn on "Prevent Storing of IP Addresses". satisfies **AC-4**, **AC-5**, **AC-6**, **AC-11**
2. **PR A, thin thread plus pages.** Add `@sentry/nextjs` (check its peer range covers Next 16.5 and Turbopack builds before installing). Write `src/lib/monitoring.ts` (`reportingEnabled`, `scrubEvent`, `pickFields`, `describeError`) with unit tests. Add `src/instrumentation.ts` (server init on the Node runtime, `onRequestError` that tags `digest` then calls `Sentry.captureRequestError`) and `src/instrumentation-client.ts` (errors only, no replay, no tracing, `sendDefaultPii: false`, `beforeSend: scrubEvent`). Wrap `next.config.ts` with `withSentryConfig`, options: `tunnelRoute: "/monitoring"`, `widenClientFileUpload: true`, `sourcemaps: { deleteSourcemapsAfterUpload: true }`, `release: { name: process.env.VERCEL_GIT_COMMIT_SHA }`, `silent: true`; with no `SENTRY_AUTH_TOKEN` it skips the upload and the build passes. Add `NEXT_PUBLIC_VERCEL_ENV` and `NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA` to the existing `env` block. Push this first as its own commit and let the preview build, to prove `withSentryConfig` works alongside the Tailwind Turbopack rule on Next 16.5 before writing the rest. Add `not-found.tsx` (with `PageShell`), `error.tsx` and `global-error.tsx` with the `retry()` prop and the copy table above. Add the config test. Verify on the PR's preview with a temporary throw commit that is reverted before merge. satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-6**, **AC-9**, **AC-11**, **AC-12**
3. **PR B, the logger.** Write `src/lib/log.ts` on top of `pickFields` and `describeError`: one JSON line per call; `warn` adds a Sentry message, `error` a Sentry exception, both tagged `event` with allowlisted fields as extras. Move every `console` call in `src/app` and `src/lib` to it with an event name and the ids it already logs (order id, event id), replacing positional arguments and whole objects. Add the `console` guard test. satisfies **AC-10**, **AC-11**
4. **Gate before PR C (owner step):** in the free Sentry account, confirm that issue alerts can filter by environment and email per issue, and that one uptime monitor is included. If uptime isn't, choose between Checkly's free tier and no uptime check, and update AC-13 through `/architect` before starting PR C. satisfies **AC-9**, **AC-13**
5. **PR C, alerts.** Add `reason` and `userId` to the webhook's `review` result and emit `order.needs_review` (path `webhook`) in the webhook route after `applyCheckoutEvent` resolves. Change `recordCompletedSession` to take `path`, use `.returning({ id })` on its guarded update, emit `order.needs_review` only when a row came back, and return `{ flagged }`; pass `checkout_complete` from the complete route and `checkout_cancel` from `closeCheckout`. Emit `stripe_webhook.failed` on every 500 path and `stripe_webhook.bad_signature` (warning) on the 400 path. Use the fingerprints in Value sourcing, and await `log.flush(2000)` on these paths. Add the route and DB tests, including the cancel path. **Owner step:** create the three alert rules, all filtered to `environment:production`: (a) a new issue with tag `event:order.needs_review` ⇒ email; (b) an issue with tag `event:stripe_webhook.failed` seen more than 0 times in 1 minute ⇒ email, action interval 5 minutes (Sentry's shortest); (c) any new production issue ⇒ email. Create the uptime monitor on `/robots.txt`, every 5 minutes. satisfies **AC-7**, **AC-8**, **AC-9**, **AC-13**
6. **Docs, in PR C.** Add the monitoring section to `docs/deployment.md` and the placeholders to `.env.example` (the owner edits `.env.example` by hand, since agents can't touch `.env*`). Note in `AGENTS.md` (via `/sync`) that app code logs only through `log`. satisfies **AC-14**

## Consequences

**Positive**:
- A failed payment confirmation or a flagged order now reaches a person within minutes instead of sitting in Vercel logs that Hobby keeps only briefly.
- A shopper's reference code finds the exact server event, release and source line.
- Logs become safe to share: allowlisted fields only, enforced by tests rather than by care.
- The tunnel keeps feature 8's CSP simple: no outside host needs to be allowed for error reports.

**Negative / tradeoffs**:
- A new outside service holds error data about the store; its free plan has a monthly event cap (about 5,000 errors as of today, verify), after which events are dropped until the month resets. A bug that loops could use it up.
- Previews share that quota.
- Every browser report costs one function call through `/monitoring`.
- `withSentryConfig` wraps the Next build. A Next upgrade now also needs a compatible `@sentry/nextjs`, so the Dependabot `next` group should move it too.
- Sentry's alert action interval means a burst of identical webhook failures emails at most once every 5 minutes, not once per failure.
- One user only on the free plan: alerts go to the owner's Sentry email.

**Neutral**:
- About 20 `console` calls change shape. Log searches use event names instead of the old `[checkout]` prefixes.
- No schema change and no migration.

## Follow-up

- [ ] Add `@sentry/nextjs` to the Dependabot `next` group (or its own group) so framework and SDK upgrades land together.
- [ ] Feature 4 (missed checkout sweep) can use a Sentry cron monitor for its scheduled job; decide that in its own spec.
- [ ] Feature 8: allow nothing extra for Sentry in the CSP (the tunnel is same origin), and consider a rate limit on `/monitoring`.
- [ ] `/sync`: record in `AGENTS.md` that server code logs only through `src/lib/log.ts`, and that `/monitoring` must stay outside the proxy matcher.
- [ ] `/sync`: add `sentry-nextjs-sdk` (`.claude/skills/sentry-nextjs-sdk/`) to the `## Agent skills` section of root `AGENTS.md` (Next.js setup is project wide), with the note not to run the wizard.
- [ ] Optional, only if an SEO or analytics tool ever needs a true 404 for catalogue URLs: check the slug in `src/proxy.ts` for `/[category]` and `/products/[slug]` and return 404 before the shell is sent (the fix the Next docs name). It needs a fast slug lookup there, and it can't help `requireAdmin` or `requireOwnOrder`, which depend on the session.
- [ ] After build step 1, connect Sentry's official hosted MCP server yourself (`https://mcp.sentry.dev/mcp`, OAuth) so `/check verify` can read real events; `/sync` then adds it to the `MCP servers:` line in `AGENTS.md`.
