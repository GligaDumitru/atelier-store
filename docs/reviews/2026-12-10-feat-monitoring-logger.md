# Review, feat/monitoring-logger, 2026-12-10

**Reviewed by**: Sonnet 5.5 (author on a different model)
**Scope**: 19 files, branch vs main (merge base 54f177b)
**Verdict**: Changes requested

## Summary
Adds `src/lib/log.ts`, an allowlist JSON logger that forwards warn and error to Sentry, moves every `console` call in `src/` onto it, adds a guard test, and fixes Sentry grouping with `setFingerprint([event])` plus `attachStacktrace: false`. The logger is small, never throws, and well tested. The one real problem is the blanket `setFingerprint([event])` in `report()`. It collapses every exception under an event name into one issue and contradicts the spec's per-order and per-event-type fingerprints that PR C's alerts rely on.

## Major
### 🟠 Blanket `setFingerprint([event])` merges distinct exceptions and breaks PR C's "new issue" alerts, `src/lib/log.ts:45`
**Problem**: `report()` sets the fingerprint to `[event]` for every call, including `log.error` with a real exception. All different exceptions logged under one event name (for example every `checkout.start_failed`, whether a Neon timeout, a Stripe 400 or a TypeError) become one Sentry issue, and their stacks no longer split. The spec's value-sourcing table (index.md:93-94) wants `["stripe_webhook.failed", event.type]` and `["order.needs_review", orderId]`; the logger has no way to pass an extra fingerprint part.
**Why it matters**: PR C's alert (a) is "a new issue with tag `event:order.needs_review`". With one issue per event name, only the first flagged order ever creates a new issue. Later orders go to an existing (possibly resolved or ignored) issue and send no email. For exceptions, a new bug under an already known event name is hidden inside an old issue, so alert (c) "any new production issue" misses it. This does not break PR B alone, but it hard-wires a decision PR C must undo, and the spec was not amended to record it.
**Suggested fix**: Apply `[event]` only where there is no exception (`captureMessage`). For `captureException`, use `["{{ default }}", event]` so stack grouping stays and the event name still separates issues. Add an optional fingerprint-extra argument (or derive it from a small allowlisted field such as `orderId` for `order.needs_review`) so PR C can follow the spec table. With `attachStacktrace: false`, message events already group by message text, so the explicit `[event]` is belt and braces. Record the final rule in the spec.

## Minor
### 🟡 Error `cause` is dropped from the log line, `src/lib/monitoring.ts:~290`
`describeError` keeps name, message and stack only. Drizzle wraps the real driver error in `DrizzleQueryError.cause`, and the old `console.error(error)` printed it. Sentry gets the chain through linked errors, but the Vercel log line no longer shows the root cause (for example the constraint name). Consider adding a redacted one-level `cause` summary (name and message only).

### 🟡 `log.flush` is never called on money paths yet, `src/app/api/stripe/webhook/route.ts:~45-70`
The spec requires `await log.flush(2000)` before the webhook returns 500 or 400 and where `order.needs_review` is emitted. PR B adds `flush` but no caller. Reports from those paths may be lost when the function freezes. The spec assigns this to PR C; make sure it is not skipped there.

### 🟡 `order.needs_review` is emitted from inside an open transaction and before the guarded write, `src/lib/checkout-webhook.ts:186`, `src/lib/checkout.ts:~412`
The webhook emits before the order update commits, so a rollback plus Stripe retry reports twice (or reports a state never stored). `recordCompletedSession` emits on every call even when the guarded update matches no row, so a reloaded `/checkout/complete` re-reports. This violates the spec invariant "once per stored transition, never inside an open transaction". PR C is scoped to fix it; it is noted here because PR B moved the lines and the new message points admins to Sentry for them.

### 🟡 `attachStacktrace: false` side effects are small but real, `src/instrumentation.ts:30`
It does not affect `onRequestError` and `captureRequestError`: Next passes `Error` instances, whose own stacks are parsed. It only drops the synthetic stack for non-`Error` values. A `log.error(event, fields, "string")` or a thrown non-Error then reaches Sentry as an exception without a stack, and `describeError` shows `NonError` with no stack either. No current caller does this. The config test only asserts the source text contains the string, which would pass if the option moved to the wrong init.

### 🟡 `log.warn` accepts an `error` argument that Sentry never sees, `src/lib/log.ts:40-48`
`report()` ignores `error` for warn, so the JSON line has the error but Sentry gets a bare message. No caller passes one today; either drop the parameter or document it.

## Nits
- ⚪ `docs/scope/scope.md:98`, PR B box is still unticked while verify.md is fully ticked (fine if ticked at merge).
- ⚪ `tests/log-guard.test.ts:35`, the console regex misses a destructured or aliased use (`const { error } = console`); cheap to add `\bconsole\b(?!\s*[.\[])`-style checks, but not worth blocking.
- ⚪ `src/app/checkout/actions.ts:68`, `log.error("checkout.bag_update_failed", {}, error)` has no id; the user id is available and cheap to add.

## Strengths
- The logger cannot throw, the allowlist is enforced in one place, and fields cannot overwrite `level` or `event`. Error redaction covers both message and the stack's first line, and `scrubEvent` re-applies the allowlist to extras as a backstop.
- Removing the duplicate log in `openCheckoutSession` (throw once, log once) honours "one failure, one event", and the guard test scans `src/` so new `console` calls fail CI.
- Runtime verification on the preview caught the `<anonymous>` grouping problem and the fix is covered by a test.

## Test coverage
`tests/log.test.ts` covers line shape, allowlist, no field overwrite, info not forwarded, exception vs message reporting, fingerprint calls, never-throws and `flush`. `tests/log-guard.test.ts` covers console and Sentry-import guards with self-checks of the regexes. `describeError` redaction has a new test. Gaps: no test that distinct exceptions under one event stay separate (the behavior in the Major finding), and the `attachStacktrace` test is a source-text check only.
