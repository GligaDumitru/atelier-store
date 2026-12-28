# Verify: error pages & monitoring · spec 0003 · updated 2026-12-10
_Steps derived from spec 0003 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

## PR A: Sentry SDK, tunnel, source maps, scrubber and branded pages

Run these on the PR's preview deploy, with `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_AUTH_TOKEN` set for Preview. Turn on "Prevent Storing of IP Addresses" in the Sentry project before the run; only events sent after that count for the location check.

The temporary throws live on a throwaway branch (for example `test/verify-error-monitoring`), never on the PR branch, and the branch is deleted after the run:
- `/verify-boom`: a server component that awaits `connection()` inside `<Suspense>` and throws (server render)
- `/verify-client`: a "Throw in browser" button that throws in its click handler (uncaught), and a "Throw while rendering" button whose click sets state so the next render throws (caught by `error.tsx`)
- `/verify-both`: a client component that always throws, rendered inside `<Suspense>` under a server component that awaits `connection()` (crashes on both sides)
- `?verify-global-error` on any page: a client component in the root layout that throws only in the browser when the URL carries that flag (caught by `global-error.tsx`)
- `/api/verify-throw`: a route handler that throws
- Not covered: a root layout throw on the server.

### UI / manual
- [x] Visit `/no/such/page` (matches no route) → status 404, branded "We couldn't find that page" inside the site header and footer, Go home and Search links → AC-1
- [x] Visit `/no-such-page`, `/products/no-such-slug` and `/no-such-category` → same branded page with `<meta name="robots" content="noindex">` (status 200 is expected) → AC-1
- [x] Sign in as a customer, visit `/admin` → branded page with `noindex` → AC-1
- [x] Sign in as user A, visit `/account/orders/<an order id of user B>` → branded page with `noindex` → AC-1
- [x] Push a temporary commit that throws in one server rendered page; open it → "Something went wrong on our side", a `Reference: <digest>` line, Try again and Go home; no error message or stack on the page → AC-2
- [x] Click Try again while the throw is still there → the error page comes back; nothing crashes → AC-2
- [x] Temporarily throw in the root layout → standalone branded page with the store's fonts and colours, same content as the error page, and exactly one event in Sentry. The test throw (`?verify-global-error`) fires only in the browser, so expect one `javascript` event and no `Reference:` line; a root layout throw on the server would instead give one `node` event whose `digest` matches the page's reference → AC-3, AC-5
- [x] Search Sentry for tag `digest:<reference from the page>` → one event, `environment:preview`, `release` = the preview's commit SHA, `routeType` tag, stack trace resolved to `src/…` source → AC-4, AC-9
- [x] Temporarily throw from a client component click handler → the event reaches Sentry through a POST to `/monitoring` (DevTools Network tab, no request to `sentry.io`), same release and environment, source mapped stack → AC-5
- [x] Temporarily make a client component throw only in the browser: a click sets state, and the next render throws. `error.tsx` catches it → branded error page with no `Reference:` line, and exactly one event reaches Sentry through `/monitoring` (no second one from `console.error`) → AC-5
- [x] Click Try again while that throw is still there → one more event per failed attempt, nothing else → AC-5
- [x] Open `/verify-both`, a client component that throws on the server as well (during the first render) → two events (one `node` with a `digest` tag, one `javascript` without; Sentry may group them as one issue, but that isn't required), and no `Reference:` line on the page. A server component render throw (above) still gives exactly one `node` event and a matching reference → AC-4, AC-5
- [x] In DevTools, confirm the browser SDK sends no replay and no transaction envelopes, only `event` envelopes → AC-5
- [x] Open the event's JSON in Sentry → user is absent or only `{ id }`; no cookies, no `authorization`, `stripe-signature` or `x-forwarded-for` header, no request body, every query value is `[redacted]`, no IP and no location (city or country) → AC-11
- [x] Trigger `notFound()` (unknown product) and a sign in redirect (visit `/account` signed out) → no Sentry event for either (this covers the server path; the browser path stays quiet because Next never passes router errors to the boundary) → AC-12
- [x] Revert the temporary throw commits before merge → AC-2

### Commands
- [x] `curl -s -o /dev/null -w '%{http_code}' https://<preview>/_next/static/chunks/<any chunk>.js.map` → `403` or `404` (not served) → AC-5
- [x] `npm run build` with no `SENTRY_AUTH_TOKEN` and no DSN → build passes, `find .next/static -name '*.map'` prints nothing → AC-5, AC-6
- [x] `npm run dev`, throw in a page → no request to `/monitoring` or Sentry (reporting off locally) → AC-6
- [x] `npm run test -- tests/monitoring.test.ts tests/monitoring-config.test.ts` → pass (gate, scrubber, allowlist, config pins) → AC-5, AC-6, AC-11, AC-12

### Value sourcing
- [x] reference code: when the error page shows one, it equals the event's `digest` tag; a browser side throw and the `/verify-both` crash show no reference line → AC-2, AC-4
- [x] `release`: equals `VERCEL_GIT_COMMIT_SHA` of the deploy, on both a server and a browser event; a new push changes it → AC-4, AC-5
- [x] `environment`: `preview` on the preview; `production` after merge → AC-4, AC-9
- [x] enabled flag: unset the Preview DSN and redeploy → site works, no events, build passes → AC-6
- [x] `routeType`: `render` for the page throw; a throwing route handler gives `route` → AC-4
- [x] user id: a render error event carries no user id → AC-11

## PR B: the allowlist logger

### UI / manual
- [x] On the PR's preview, send a webhook event with no order id: `stripe trigger checkout.session.completed` with the Stripe CLI pointed at the preview's endpoint → Vercel runtime logs show one JSON line `{"level":"warn","event":"stripe_webhook.no_order_id","eventId":"evt_…","eventType":"checkout.session.completed"}` and nothing else for that request → AC-10
- [x] In Sentry, that request gives one `warning` message titled `stripe_webhook.no_order_id`, tagged `event: stripe_webhook.no_order_id` and `environment: preview`, with only `eventId` and `eventType` as extras → AC-10
- [x] Open that event's JSON in Sentry → no email, name, address, cookie, header value or query value; no whole Stripe object → AC-11
- [x] On `/admin/stock`, the "under review" note names the event `order.needs_review` → AC-10

### Commands
- [x] `grep -rnE "console\.(log|info|warn|error|debug|trace)\s*\(" src | grep -v "^src/db/" | grep -v "^src/lib/log.ts"` → prints nothing → AC-10
- [x] `npm run test -- tests/log.test.ts tests/log-guard.test.ts tests/monitoring.test.ts` → pass (JSON line shape, allowlist, error reduction with query params redacted, Sentry forwarding, never throws, guard) → AC-10, AC-11

### Value sourcing
- [x] `event` tag: equals the first argument of the `log.warn` / `log.error` call (check `stripe_webhook.no_order_id` above) → AC-10
- [x] fields: only allowlisted keys reach the line and the extras; an error appears only as `{ name, message, stack }` (plus a Stripe error's `type`, `code`, `requestId`) → AC-10, AC-11 (the field part was seen on the preview; the error part was accepted on `tests/log.test.ts`, since no safe input makes the preview log a real error)

## PR C: alerts, uptime and the runbook

Run the webhook steps on the PR's preview, forwarding with `stripe listen` as in `docs/deployment.md` (Webhooks on a preview). Each flagged order needs a `pending` order that still holds stock: start a checkout on the preview, leave the Stripe page unpaid, then send `stripe trigger checkout.session.completed --override checkout_session:client_reference_id=<order id>` (the trigger's amount differs, so the order is flagged).

### UI / manual
- [x] Flag two different pending orders through the webhook → Vercel logs show one `{"level":"error","event":"order.needs_review",…,"path":"webhook"}` line per order, written after the webhook's 200; Sentry shows **two** issues titled `order.needs_review`, one per order, both `environment: preview` → AC-8
- [x] Send the same Stripe event again (Stripe CLI `events resend <evt>`) → 200 `duplicate`, no new log line and no new Sentry event → AC-8
- [x] `curl -X POST <preview>/api/stripe/webhook` with the bypass cookie and no `stripe-signature` → 400; Sentry gets one `warning` titled `stripe_webhook.bad_signature` with `reason: missing`, and no email arrives → AC-7, AC-9
- [x] No email arrives for any of the preview events above (every rule is filtered to production) → AC-9
- [x] In Sentry, each of rules (a), (b) and (c) shows `environment: production`, the right `event` tag filter and an email action; its "Send Test Notification" email arrives → AC-7, AC-8, AC-9
- [x] Sentry's default "Send a notification for high priority issues" rule is removed or filtered to production → AC-9
- [x] The uptime monitor checks `https://atelier-store.gligadumitru.com/robots.txt` (moved from the home page on 2026-12-28) every 5 minutes for `production`, and its downtime alert emails you; **Settings → Subscription** shows it stays after the trial → AC-13
- [x] `docs/deployment.md` has the Monitoring section (setup, variables, the three rules, uptime, IP setting, reference code search) and `.env.example` has `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` placeholders → AC-14

### Commands
- [x] `npm run test -- tests/stripe-webhook.test.ts tests/log-fingerprints.test.ts tests/checkout-routes.test.ts tests/log.test.ts` → pass (every 500 reports `stripe_webhook.failed`, both 400s warn, review reported after apply with a flush, fingerprints pinned) → AC-7, AC-8
- [x] `RUN_DB_TESTS=1 npm run test -- tests/checkout.db.test.ts` against a dev branch → pass (one report per stored flag from `/checkout/complete` and the cancel path, none when the guarded update matched nothing, none from inside the webhook's transaction) → AC-8

### Value sourcing
- [x] `reason`: the webhook line carries `planTransition`'s reason (for example `session does not match order`); a `/checkout/complete` flag carries `completed session does not match order` → AC-8
- [x] `path`: `webhook` from the webhook; `checkout_complete` and `checkout_cancel` from the two shopper routes (DB tests) → AC-8
- [x] `userId`: equals the flagged order's `user_id` in the database, never the signed in shopper read inside the logger → AC-8, AC-11
- [x] fingerprint: two orders give two `order.needs_review` issues; `stripe_webhook.failed` groups by event type, or `unverified` before the event is verified → AC-7, AC-8
- [x] `orderId` on `stripe_webhook.failed`: present when the failing event's `metadata.order_id` is a valid order id, absent otherwise (route tests) → AC-7

## Acceptance-criteria coverage
- AC-1: not found steps · AC-2: error page and retry steps · AC-3: root layout throw · AC-4: digest search and release · AC-5: tunnel, maps not served, no replay or tracing · AC-6: local dev, missing DSN, missing token · AC-9: environment `preview` · AC-11: event JSON check and unit tests · AC-12: no events for `notFound()` and redirect
- AC-10: PR B logger steps, grep and guard test · AC-11: PR B event JSON check and redaction tests
- AC-7: bad signature warning, rule (b) test email, route tests · AC-8: two flagged orders, resend, DB tests, value steps · AC-9: no preview emails, every rule filtered to production · AC-13: uptime monitor and subscription check · AC-14: runbook section and `.env.example` placeholders
