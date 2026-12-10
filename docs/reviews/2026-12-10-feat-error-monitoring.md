# Review, feat/error-monitoring, 2026-12-10

**Reviewed by**: Sonnet 5.5 (author on a different model)
**Scope**: 19 files (plus vendored skill docs, skimmed), branch vs main
**Verdict**: Changes requested

## Summary
PR A of spec 0003: Sentry SDK wiring (server `onRequestError`, errors-only browser client, `/monitoring` tunnel, source maps deleted after upload), a pure scrubber/allowlist module, and branded not-found / error / global-error pages. The design is careful and well documented. Gating, `dataCollection`, header/cookie/body/query scrubbing, digest-only error pages, own `<html>` in `global-error`, and double-report avoidance are all sound. One privacy gap undermines AC-11: exception messages are not scrubbed, and Drizzle query errors embed bound parameters in their message.

## Major
### 🟠 Exception messages are not scrubbed; Drizzle query errors carry bound params (emails, addresses), `src/lib/monitoring.ts:130`
**Problem**: `scrubEvent` never touches `exception.values[].value` (or `message`). `DrizzleQueryError` (drizzle-orm 0.45, `node_modules/drizzle-orm/errors.js:12`) builds its message as `Failed query: <sql>\nparams: <params>`. Any DB failure that reaches `onRequestError` (a page render, route handler or server action hitting an auth lookup by email, an order insert with shipping fields, etc.) sends those parameter values to Sentry as the exception message. `databaseQueryData: false` only governs spans/breadcrumbs, not the thrown message.
**Why it matters**: AC-11 and the Security model promise no email, name or address leaves the app in a report. A transient Neon outage during sign-in or checkout would break that promise, and the verify run (a hand-thrown `Error`) could not have caught it.
**Suggested fix**: In `scrubEvent`, cut `exception.values[].value` that starts with `Failed query:` down to the SQL (or drop everything from `\nparams:`), and add a unit test with a `DrizzleQueryError`-shaped event. Consider the same for `event.message`. Also add a note to spec 0003 that error messages are app-controlled text.

## Minor
### 🟡 Docs and env placeholders for new variables not in this PR, `docs/specs/0003-error-pages-monitoring/index.md` (Build plan 6)
**Problem**: This PR introduces `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `/monitoring` and the tunnel/proxy rule, but `.env.example`, `docs/deployment.md` and `AGENTS.md` are deferred to PR C. AGENTS.md says each PR ships code, tests and docs.
**Why it matters**: If PR A merges alone, production has Sentry config nobody can find documented, and the "keep `/monitoring` out of the proxy matcher" invariant is only pinned by a test.
**Suggested fix**: Add at least the env var names and the matcher invariant to AGENTS.md/deployment.md now, or state in the PR description that C completes the docs.

### 🟡 Unrelated permission change bundled in, `.claude/settings.json:16`
**Problem**: Removes `Bash(curl *)` from the deny list (commit e27fa5e). It is tooling, not part of this feature.
**Why it matters**: `.env*` read/edit denies do not stop `curl` from posting a file or env out of the machine; the broader allow weakens the repo's secret-handling stance. A reviewer of a monitoring PR may miss it.
**Suggested fix**: Ship it as its own `chore(tooling)` PR, or narrow it to an allowlist of specific `curl` patterns used for verify.

### 🟡 Config tests assert source text, not behaviour, `tests/monitoring-config.test.ts:15-86`
**Problem**: Most tests are `toContain` on file text (`tunnelRoute`, `sourcemaps: { delete: true }`, `scope.setTag` order). A reformat or an equivalent rewrite fails them while a real regression (e.g. an option the SDK ignores) passes. `onRequestError` (digest extraction, NEXT_RUNTIME guard) and `ErrorView` (digest vs no-digest reporting, no message/stack rendered) have no behavioural test.
**Why it matters**: The double-report rule and the digest-only display are the core of AC-2/AC-5 and are protected only by regexes.
**Suggested fix**: Add a small test that renders `ErrorView` with a mocked `@sentry/nextjs` (digest present: no capture and `Reference:` shown; absent: one capture and no message text) and one for `onRequestError` with a mocked Sentry.

### 🟡 Spec and code differ on `sendDefaultPii`, `docs/specs/0003-error-pages-monitoring/index.md` (AC-11, Build plan 2)
**Problem**: The spec says `sendDefaultPii: false`; the code relies on `dataCollection` and leaves `sendDefaultPii` unset (default off in v11). Behaviour is fine, wording is stale.
**Suggested fix**: Update the spec line to say `dataCollection` replaces it, or set `sendDefaultPii: false` explicitly as a belt and braces.

### 🟡 Dependabot group follow-up still open, `docs/specs/0003-error-pages-monitoring/index.md` (Follow-up)
**Problem**: `@sentry/nextjs` is pinned to an exact `11.25.0` but is not in a Dependabot group with `next`, and AGENTS.md says Next upgrades must stay compatible.
**Suggested fix**: Do it in this PR or PR C; it is a one-line `dependabot.yml` change.

### 🟡 `request.env` and `extra` not scrubbed, `src/lib/monitoring.ts:142`
**Problem**: The request scrub removes cookies, data, headers, url and query string but not `request.env` (can carry `REMOTE_ADDR` on some SDK paths) or `extra`/`contexts` beyond `nextjs.request_path`.
**Suggested fix**: Delete `request.env` too. The verify run showed no IP, so this is defence in depth.

## Nits
- ⚪ `src/instrumentation.ts:44`, `"digest" in error` then `String(error.digest)` would tag `"undefined"` if `digest` is explicitly undefined; guard on a string type.
- ⚪ `src/app/error.tsx:6`, the component is named `Error`, shadowing the global `Error` inside the module; `ErrorPage` avoids confusion.
- ⚪ `docs/specs/0003-error-pages-monitoring/verify.md`, the `environment: production` step is unchecked until after merge (expected), so PR A is not fully verified yet.

## Strengths
- Privacy is defence in depth: `dataCollection` turns off collection at the source, `scrubEvent` is a pure backstop (user cut to `{id}`, IP-bearing headers, cookies, bodies, query values and breadcrumb URLs), control-flow digests are dropped, and `console` breadcrumbs are removed.
- Gating is correct and fail-safe: reporting needs `VERCEL_ENV` in production/preview plus a DSN, server loads only on `nodejs`, and a missing token or DSN builds clean. Client source maps are deleted after upload and the tunnel stays outside the proxy matcher (pinned by a test).
- Error pages show only the digest, `global-error` brings its own `<html>`/`<body>`, fonts and CSS (shared via `fonts.ts`), and the double-report rule (client reports only digest-less errors) is reasoned through and guarded by a test that fails if Next's production handling changes.

## Test coverage
`tests/monitoring.test.ts` covers the gate, URL/query redaction, every `scrubEvent` rule (including immutability and a whole-event leak sweep), `pickFields`, `describeError` and `DATA_COLLECTION`. Good. Gaps: exception-message scrubbing (the Major above), behavioural tests for `ErrorView` and `onRequestError`, and config checks that rely on string matching. Spec AC-1 to AC-6, AC-9 (preview), AC-11 and AC-12 are met for PR A per verify.md; AC-7, AC-8, AC-10, AC-13 and AC-14 are correctly deferred to PRs B and C.
