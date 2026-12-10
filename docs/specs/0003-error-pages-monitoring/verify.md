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
- [ ] Visit `/no/such/page` (matches no route) → status 404, branded "We couldn't find that page" inside the site header and footer, Go home and Search links → AC-1
- [ ] Visit `/no-such-page`, `/products/no-such-slug` and `/no-such-category` → same branded page with `<meta name="robots" content="noindex">` (status 200 is expected) → AC-1
- [ ] Sign in as a customer, visit `/admin` → branded page with `noindex` → AC-1
- [ ] Sign in as user A, visit `/account/orders/<an order id of user B>` → branded page with `noindex` → AC-1
- [ ] Push a temporary commit that throws in one server rendered page; open it → "Something went wrong on our side", a `Reference: <digest>` line, Try again and Go home; no error message or stack on the page → AC-2
- [ ] Click Try again while the throw is still there → the error page comes back; nothing crashes → AC-2
- [ ] Temporarily throw in the root layout → standalone branded page with the store's fonts and colours, same content as the error page, and exactly one event in Sentry. The test throw (`?verify-global-error`) fires only in the browser, so expect one `javascript` event and no `Reference:` line; a root layout throw on the server would instead give one `node` event whose `digest` matches the page's reference → AC-3, AC-5
- [ ] Search Sentry for tag `digest:<reference from the page>` → one event, `environment:preview`, `release` = the preview's commit SHA, `routeType` tag, stack trace resolved to `src/…` source → AC-4, AC-9
- [ ] Temporarily throw from a client component click handler → the event reaches Sentry through a POST to `/monitoring` (DevTools Network tab, no request to `sentry.io`), same release and environment, source mapped stack → AC-5
- [ ] Temporarily make a client component throw only in the browser: a click sets state, and the next render throws. `error.tsx` catches it → branded error page with no `Reference:` line, and exactly one event reaches Sentry through `/monitoring` (no second one from `console.error`) → AC-5
- [ ] Click Try again while that throw is still there → one more event per failed attempt, nothing else → AC-5
- [ ] Open `/verify-both`, a client component that throws on the server as well (during the first render) → two events (one `node` with a `digest` tag, one `javascript` without; Sentry may group them as one issue, but that isn't required), and no `Reference:` line on the page. A server component render throw (above) still gives exactly one `node` event and a matching reference → AC-4, AC-5
- [ ] In DevTools, confirm the browser SDK sends no replay and no transaction envelopes, only `event` envelopes → AC-5
- [ ] Open the event's JSON in Sentry → user is absent or only `{ id }`; no cookies, no `authorization`, `stripe-signature` or `x-forwarded-for` header, no request body, every query value is `[redacted]`, no IP and no location (city or country) → AC-11
- [ ] Trigger `notFound()` (unknown product) and a sign in redirect (visit `/account` signed out) → no Sentry event for either (this covers the server path; the browser path stays quiet because Next never passes router errors to the boundary) → AC-12
- [ ] Revert the temporary throw commits before merge → AC-2

### Commands
- [ ] `curl -s -o /dev/null -w '%{http_code}' https://<preview>/_next/static/chunks/<any chunk>.js.map` → `403` or `404` (not served) → AC-5
- [ ] `npm run build` with no `SENTRY_AUTH_TOKEN` and no DSN → build passes, `find .next/static -name '*.map'` prints nothing → AC-5, AC-6
- [ ] `npm run dev`, throw in a page → no request to `/monitoring` or Sentry (reporting off locally) → AC-6
- [ ] `npm run test -- tests/monitoring.test.ts tests/monitoring-config.test.ts` → pass (gate, scrubber, allowlist, config pins) → AC-5, AC-6, AC-11, AC-12

### Value sourcing
- [ ] reference code: when the error page shows one, it equals the event's `digest` tag; a browser side throw and the `/verify-both` crash show no reference line → AC-2, AC-4
- [ ] `release`: equals `VERCEL_GIT_COMMIT_SHA` of the deploy, on both a server and a browser event; a new push changes it → AC-4, AC-5
- [ ] `environment`: `preview` on the preview; `production` after merge → AC-4, AC-9
- [ ] enabled flag: unset the Preview DSN and redeploy → site works, no events, build passes → AC-6
- [ ] `routeType`: `render` for the page throw; a throwing route handler gives `route` → AC-4
- [ ] user id: a render error event carries no user id → AC-11

## Acceptance-criteria coverage
- AC-1: not found steps · AC-2: error page and retry steps · AC-3: root layout throw · AC-4: digest search and release · AC-5: tunnel, maps not served, no replay or tracing · AC-6: local dev, missing DSN, missing token · AC-9: environment `preview` · AC-11: event JSON check and unit tests · AC-12: no events for `notFound()` and redirect
- AC-7, AC-8, AC-10, AC-13, AC-14: PR B and PR C, steps added when those land
