# 0004. A scheduled sweep that settles stale checkouts from Stripe's own record

**Date**: 2026-12-11
**Status**: Proposed

## Summary

Checkout holds stock while a shopper pays. If Stripe's webhook (the message Stripe sends when a checkout ends) never arrives, that stock stays held forever, and a paid order can stay unpaid in our records. This spec adds a sweep: every 15 minutes, a private Vercel Schedules function finds orders that should have ended, asks Stripe what really happened to each one, and applies the same change the webhook would have made, through the same code. It never releases stock for a session Stripe says is paid, it is safe to run twice or alongside the webhook, and it checks in with Sentry so you hear about it if it stops.

## Requirements

**User stories**:
- As the store owner, I want stock held by abandoned checkouts to come back on sale on its own, so a missed webhook never hides a product as sold out.
- As the store owner, I want a payment Stripe took to show as paid even when its webhook was lost, so I ship what was paid for.
- As the store owner, I want to be told when the sweep stops running or gives up on an order, so a broken safety net doesn't go unnoticed.

**Acceptance criteria**:
- **AC-1**: In production, a scheduled run every 15 minutes selects up to 50 stale orders: first sessionless `pending` orders (no `stripe_checkout_session_id`, `created_at` more than 5 minutes ago), then `pending` orders with a session, then `processing` orders, each group oldest `expires_at` first. A stale order with a session is one in `pending` or `processing` whose `expires_at` is more than 15 minutes ago. Orders past the cap wait for the next run. A run stops taking new orders after 240 seconds and leaves the rest for the next run.
- **AC-2**: For each stale order with a session, the sweep retrieves that session (and its PaymentIntent) from Stripe's API and applies the change the webhook would have made, through the same shared code: session expired releases the order as `expired`; session complete and paid sets `paid` (with PaymentIntent and shipping address); payment failed or canceled releases it as `failed`; payment still in progress moves `pending` to `processing` and leaves `processing` as is; a session that doesn't match the order (reference, amount, currency) sets `needs_review` and reports `order.needs_review` with `path` `checkout_sweep`.
- **AC-3**: A `pending` order's session still `open` when the sweep reaches it is expired through Stripe first, then handled as in AC-2 using the session Stripe returns (so a session that completed in the meantime is recorded as complete, not released). A `processing` order whose session reads `open` is never expired; the sweep waits.
- **AC-4**: An order's stock is released at most once, even when the webhook, a shopper's cancel, or a second sweep run handles the same order at the same moment: exactly one `release` row in `stock_movements` per product per order.
- **AC-5**: A session Stripe reports as paid, or whose PaymentIntent has succeeded, is never released.
- **AC-6**: A `pending` order with no session id older than 5 minutes is released as `cancelled` without any Stripe call, whatever its `expires_at`; one 5 minutes old or younger is left alone; one whose session id is saved between the read and the release is left alone.
- **AC-7**: The sweep can't be triggered from the public internet: it runs as a private Schedules function with no URL. If the build's first step shows a Next.js route can't be a private target, or that a direct request to its path still reaches the handler, the fallback is mandatory: it runs as a Schedules path target that refuses (401, before any database or Stripe call) every request without `Authorization: Bearer <CRON_SECRET>`, compared in constant time, and refuses all requests when `CRON_SECRET` is unset.
- **AC-8**: Each run logs one `checkout_sweep.run` line (`count` = orders checked, `outcome` = `ok` or `failed`) and one `checkout_sweep.applied` line per order it changed (`orderId`, `outcome` = the transition kind or `cancelled`, `status` = the order's new status); products it restocked have `product:${slug}` and `products` invalidated.
- **AC-9**: Running the sweep twice in a row changes nothing the second time: no status change and no movement row, and for orders with nothing left to do, no log line besides the run line. Orders that are stuck or failing log again each run (AC-10, AC-11); Sentry groups those repeats into one issue per order by fingerprint, so they alert once.
- **AC-10**: A Stripe error on one order logs `checkout_sweep.order_failed` (a warning, with `orderId` and `reason`), leaves that order untouched and goes on with the rest; the next run retries it. A database failure fails the whole run, logs `checkout_sweep.failed` as an error and fails the Sentry check in.
- **AC-11**: An order the sweep leaves open, whether its Stripe call succeeded or failed, while it is in `processing` more than 7 days after `created_at`, or `pending` more than 2 hours past `expires_at`, or `processing` with no session id, logs `checkout_sweep.stuck` as an error (`orderId`, `status`, `reason`), fingerprinted by order id (one Sentry issue per order), and a production Sentry alert rule emails you on a new one.
- **AC-12**: Each run checks in with a Sentry cron monitor (schedule every 15 minutes, UTC, 20 minute margin, 5 minute max runtime): `in_progress` at the start, then `ok` or `error`, tagged with the environment so a preview never alerts, and flushed by `log.flush` before the route returns. A missed or failed run alerts you in production. Check ins go through `src/lib/log.ts`, so the "only the logger imports Sentry" rule still holds.
- **AC-13**: The "past expiry" note on `/admin/stock` says the sweep runs every 15 minutes and returns those units within about 30 minutes of expiry, and still says not to add them back by hand.
- **AC-14**: `paid` is still written by one function only, now shared by the webhook and the sweep; the webhook's behavior is unchanged (its existing tests pass untouched), and the AGENTS.md checkout rules say "only Stripe data verified server side sets `paid`: the webhook (signed events) and the sweep (sessions fetched from Stripe's API)".
- **AC-15**: The schedule is active in production only. Previews stay off unless enabled by hand. `docs/deployment.md` covers enabling it on a preview, running it once by hand, the two new alert rules, the cron monitor and the Stripe key permission the sweep needs.

## Decision

**Chosen option**: Option 1: Per order session check on a private Vercel Schedules function, sharing the webhook's write path.

Every 15 minutes, a private Vercel Schedules function retrieves each stale order's own Checkout Session and PaymentIntent from Stripe, turns that state into the webhook event it stands for, and applies it through the same `planTransition` and write code the webhook uses.

**Implementation skills**: `vercel-schedules` (Vercel plugin skill) · `stripe-best-practices` (Stripe plugin skill) · `sentry-nextjs-sdk` (Sentry skill, for the cron monitor check in)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Feature design

**Data model sketch**:

No schema change. The sweep reads and writes existing columns only.

| Table | Columns used | How |
|---|---|---|
| `orders` | `id`, `user_id`, `status`, `total_cents`, `currency`, `stripe_checkout_session_id`, `expires_at`, `created_at`, `stock_released_at`, `stripe_payment_status`, `stripe_payment_intent_id`, `shipping`, `paid_at`, `updated_at` | selected through `orders_open_expires_idx` (partial on `status in ('pending','processing')`); the sessionless branch filters `pending` rows, at most one per user |
| `order_items` | `product_id`, `slug`, `quantity` | read by `releaseInTx` to restock |
| `products` | `stock_quantity` | incremented by `releaseInTx` |
| `stock_movements` | new `release` rows | written by `releaseInTx`, same transaction |

Idempotency comes from the guards that already exist: `releaseInTx` only matches `stock_released_at IS NULL` and a status in `from`; the paid and processing updates only match an open status; the order row is locked `FOR UPDATE` before deciding. No `stripe_events` row is written for a sweep change (there is no event id), and none is needed, because the status guards make every change apply at most once.

**State transitions** (what the sweep may do; same table as the webhook):

| Current status | Stripe says | New status | Stock |
|---|---|---|---|
| `pending`, no session, older than 5 min | (not asked) | `cancelled` | released |
| `pending` | session `expired` | `expired` | released |
| `pending` / `processing` | complete, `payment_status` paid or no_payment_required, matches | `paid` | kept (sold) |
| `pending` / `processing` | complete, unpaid, PaymentIntent `succeeded`, matches | `paid` | kept |
| `pending` / `processing` | complete, unpaid, PaymentIntent `requires_payment_method` or `canceled` | `failed` | released |
| `pending` | complete, unpaid, PaymentIntent `processing` (or other in flight state) | `processing` | kept |
| `processing` | complete, unpaid, PaymentIntent `processing` | unchanged (wait) | kept |
| `pending` / `processing` | complete, session does not match order | `needs_review` | kept |
| `pending` | `open` | expire it at Stripe, then use the returned session (rows above); if expiring errors, retrieve again (as `closeCheckout` does); an error on that retrieve is a per order Stripe error (AC-10) | |
| `processing` | `open`, or `status` null | unchanged (wait), counts toward stuck | kept |
| `pending` | `status` null | unchanged (wait), counts toward stuck | kept |
| `processing`, no session id (should not exist) | (not asked) | unchanged, logged as stuck | kept |
| any | session id on the locked row differs from the one retrieved | unchanged (outcome `none`): a newer checkout replaced it, the next run reads the new one | kept |

The mapping from Stripe state to a handled event is a pure function in `src/lib/checkout-core.ts`:

```ts
// Which webhook event a retrieved session stands for, or "wait".
sweepEventFor(
  session: { status: "open" | "complete" | "expired" | null; paymentStatus: string },
  paymentIntentStatus: string | null,
): HandledEvent | "wait"
// expired → "checkout.session.expired"
// complete + paid/no_payment_required → "checkout.session.completed"
// complete + unpaid + PI succeeded → "checkout.session.async_payment_succeeded"
// complete + unpaid + PI requires_payment_method | canceled → "checkout.session.async_payment_failed"
// complete + unpaid + PI anything else → "checkout.session.completed" (planTransition then moves pending to processing, leaves processing alone)
// open → "wait" (for pending the caller expires it first, so this only happens if expiring failed; for processing it never expires)
// null → "wait"
```

`planTransition` then decides from the order's locked current status exactly as it does for a real event, so a sweep can never do something the webhook wouldn't.

**API surface**:

| Surface | Kind | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `src/app/api/checkout-sweep/route.ts` `POST` | Vercel Schedules `function` target, wrapped in `handleSchedule` from `@vercel/schedules`, declared in `vercel.json` with the `schedule/v1beta` trigger as its only trigger and a schedule named `checkout-sweep` at `*/15 * * * *` (UTC, Hobby jitter 15) | schedule metadata (name, execution id, scheduled time), used for logs only | 200 on a completed run (even with per order Stripe errors); 500 when the run fails | private: no URL, only Vercel's scheduler can invoke it | 500 on database failure |
| Same route, fallback only (AC-7) | Schedules `path` target, `POST` | `Authorization: Bearer <CRON_SECRET>` | as above | bearer secret, constant time compare, before any other work | 401 missing or wrong secret, 401 when `CRON_SECRET` is unset |
| `runCheckoutSweep(now = new Date(), deadlineMs = 240_000)` in `src/lib/checkout-sweep.ts` (`server-only`) | the run, called by the route and by DB tests; handles orders one at a time, stops taking new ones at the deadline, and after each order (success or Stripe error) decides `stuck` from the selected row unless the order changed | `now`, deadline | `{ checked, slugs, results }` | n/a (server only) | throws on database failure |
| `sweepOrder(order)` in `src/lib/checkout-sweep.ts` | one order: Stripe reads outside a transaction, then one transaction that locks the order, checks its session id still equals the retrieved one (else outcome `none`), re-plans from the locked status and applies with `ownSession = true` | a selected order row | `{ outcome, status?, slugs, review?, warning? }` | n/a | throws a Stripe error, caught per order by the run |
| `applyTransition(tx, order, transition, session, ownSession)` in `src/lib/checkout-webhook.ts` | everything `applyCheckoutEvent` does after `planTransition`, extracted unchanged: the `!ownSession` downgrade, `now`, `shippingOf`, the `missing_shipping` warning, `stripeFields` and the `switch`; the only writer of `paid` | locked order (`id`, `userId`, `status`, `totalCents`, `currency`, `stripeCheckoutSessionId`), planned transition, session | `EventResult` minus duplicate handling (including `review` and `warning`) | n/a | none new |
| `log.monitor(slug, fn)` in `src/lib/log.ts` | wraps a run in a Sentry cron check in (`withMonitor`, upserting the monitor config from code); a no op wrapper when reporting is off | slug `checkout-sweep`, the run | the run's result | n/a | never throws its own error |

The route exports `maxDuration = 300`. The run's select reads `id`, `userId`, `status`, `totalCents`, `currency`, `stripeCheckoutSessionId`, `createdAt`, `expiresAt`; the locked select in `sweepOrder` reads the same columns `applyCheckoutEvent` locks today. The sweep reports `review` (as `order.needs_review`, `path` `checkout_sweep`) and `warning` (`stripe_webhook.missing_shipping`, the existing event) after commit, the same way the webhook route does. The route invalidates `product:${slug}` and `products` with `revalidateTag(tag, { expire: 0 })` for restocked slugs, then `await log.flush(…)` before returning, as the webhook route does. `src/proxy.ts`'s matcher (`/account`, `/admin`, `/checkout`) does not cover `/api/checkout-sweep`, and must not.

**Value sourcing**:

| Action | Value produced / displayed | Source |
|---|---|---|
| select stale orders | "now", the 15 minute grace, the 5 minute sessionless age, the cap of 50 | `now` argument (defaults to the clock); constants `SWEEP_GRACE_MS`, `SWEEP_BATCH`, `SWEEP_DEADLINE_MS` in `checkout-core.ts`; `SESSIONLESS_ABANDONED_MS` (already in `checkout.ts`, export it) |
| sweep one order | session status, payment status, amount, currency, reference, shipping | `stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id, { expand: ["payment_intent"] })`, read with the client's pinned API version, so the address is under `collected_information.shipping_details` (read through the existing `shippingOf`) |
| sweep one order | PaymentIntent status and id | the expanded `session.payment_intent` (`status`, `id`); null when the session has none |
| expire an open session | the session after expiring | the return value of `stripe.checkout.sessions.expire(id)`; on error, `retrieve` again (as `closeCheckout` does) |
| decide the change | handled event, then transition | `sweepEventFor(…)`, then `planTransition(event, locked order status, facts, order)` |
| release | restocked slugs, movement rows | `releaseInTx` (existing) |
| paid | `paid_at`, `stripe_payment_intent_id`, `stripe_payment_status`, `shipping` | `now` inside the transaction; the session fields above (same `stripeFields` as the webhook) |
| own session check | the session id to compare | `orders.stripe_checkout_session_id` on the locked row against the retrieved `session.id` |
| stuck check | order age, reason | from the selected row: `orders.created_at` (processing over 7 days), `orders.expires_at` (pending over 2 hours past) against `now`, or a `processing` row with no session id; constants `STUCK_PROCESSING_MS`, `STUCK_PENDING_MS`; `reason` is `processing_too_long`, `pending_past_expiry` or `processing_without_session` |
| stuck log | `orderId`, `status`, `reason` | the selected row; the reason above |
| run log | `count`, `outcome` | number of orders handled before the deadline; `ok` or `failed` |
| applied log | `orderId`, `outcome`, `status` | the order; the transition kind (`release`, `paid`, `processing`, `review`) or `cancelled` for sessionless; the order's new status |
| review report | `reason`, `userId`, `sessionId`, `path` | the transition's reason; `orders.user_id`; the session id; the literal `checkout_sweep` (added to `CompletionPath`) |
| cron check in | slug, schedule, margin, max runtime | constants: `checkout-sweep`, `*/15 * * * *` UTC, margin 20 minutes, max runtime 5 minutes |
| admin note | the cadence and the "about 30 minutes" | written copy, matching the schedule and `SWEEP_GRACE_MS` |

**Key invariants**:
- `paid` is written in one place, `applyTransition`, and only from Stripe data verified server side (a signed event, or a session fetched by our secret key).
- A session Stripe reports paid, or a PaymentIntent that succeeded, never leads to a release (`planTransition` never returns `release` for those, and `sweepEventFor` never maps them to `expired` or `async_payment_failed`).
- Stock goes back at most once per order (`releaseInTx` guards, unchanged).
- The decision is made on the order's status read under its row lock, never on the status read before the Stripe call.
- No Stripe call happens inside a database transaction (a slow Stripe never holds a row lock).
- Nothing is reported from inside a transaction; `applied`, `needs_review` and `stuck` lines are logged after commit, and flushed before the route returns.
- Orders in `paid`, `needs_review`, `cancelled`, `expired` or `failed` are never selected.

**Security model**:
- No user can start a run: the target is private (or, in the fallback, guarded by a 32 byte random `CRON_SECRET`, its own value per environment, never committed).
- The sweep acts on any user's orders, but only moves them along the transitions the webhook already may make, from Stripe's own record; it takes no input from a request.
- Logs carry only allowlisted fields (`orderId`, `userId`, `sessionId`, `reason`, `outcome`, `count`, `path`); never an email, address or whole Stripe object.
- The Stripe restricted key (`rk_…`) needs Checkout Sessions write (already granted, for expire) and PaymentIntents read (check, and add if missing, in each environment's sandbox).
- Payments are in scope for PCI only through Stripe Checkout; the sweep never sees card data.

**Configuration required**:
- `@vercel/schedules` package (new dependency).
- `vercel.json`: a `functions` entry for the sweep route with `experimentalTriggers: [{ "type": "schedule/v1beta" }]`, and `schedules.checkout-sweep` (`schedule` `*/15 * * * *`, `function` = the route's build output path, confirmed in build step 1).
- `CRON_SECRET`: fallback only (AC-7). Random, at least 32 bytes, a separate Secret per environment.
- Sentry: a cron monitor `checkout-sweep` (upserted by the first check in) and two alert rules (see `docs/deployment.md`). Free plan monitor limits to be confirmed at build time.
- Stripe: PaymentIntents read permission on each environment's restricted key.

**Critical test scenarios**:
- Happy path: a `pending` order 20 minutes past expiry whose fake Stripe session is `expired` is released as `expired` with one movement row per product, its slugs invalidated, and one `applied` line, verifies **AC-1**, **AC-2**, **AC-8**.
- Paid: a stale order whose session is complete and paid ends `paid` with PaymentIntent and address and no movement row; one whose session is unpaid but PaymentIntent succeeded ends `paid` too, verifies **AC-2**, **AC-5**.
- Race: the webhook's `expired` event and the sweep run against the same order at once (two connections); exactly one release, verifies **AC-4**.
- Open session: the fake `expire` returns `complete` and paid; the order ends `paid`, not released, verifies **AC-3**, **AC-5**.
- Sessionless: orders at 4 and 6 minutes old; only the 6 minute one is `cancelled`; saving a session id before the release leaves it `pending`, verifies **AC-6**.
- Twice: a second run right after the first writes nothing, verifies **AC-9**.
- Stripe error: the fake throws for one of three orders; the other two are handled, the failing one is untouched, `order_failed` is logged, the run returns 200, verifies **AC-10**.
- Stuck: a `processing` order 8 days old with PaymentIntent still `processing` stays as is and logs `checkout_sweep.stuck` fingerprinted by its id; a `pending` order 3 hours past expiry whose retrieve keeps failing logs both `order_failed` and `stuck`, verifies **AC-10**, **AC-11**.
- Replaced session: the locked row's session id differs from the retrieved one; nothing changes, verifies **AC-4**.
- Processing and open: a `processing` order whose session reads `open` is not expired and stays as is, verifies **AC-3**.
- Cap: 60 stale orders (2 sessionless, 50 pending, 8 processing); one run handles the 2 sessionless and 48 pending, verifies **AC-1**.
- Deadline: with a deadline of 0, the run handles no order and logs `count` 0, verifies **AC-1**.
- Not public: (fallback only) a request without the bearer, with a wrong one, or with `CRON_SECRET` unset gets 401 and touches nothing, verifies **AC-7**.
- Webhook unchanged: the existing `checkout.db.test.ts` and `checkout-core` tests pass without edits after the extraction, verifies **AC-14**.

## Build plan

Tracer Bullet: prove the scheduler first (the one unknown), then one thin path through every layer (schedule, Stripe, shared write, stock, cache, logs) for the most common case, then widen.

1. Scheduler spike on a preview: add `@vercel/schedules`, a route that only logs a run, the `vercel.json` trigger and schedule; find the route's build output path with `vercel build`; deploy the branch, enable the schedule on that preview with `vercel schedules enable checkout-sweep --git-branch <branch>`, run it with `vercel schedules invoke`, and confirm three things: it has no public URL (a direct request does not reach the handler), `revalidateTag(…, { expire: 0 })` works inside the scheduled run, and `log.flush` completes before it returns. If a direct request reaches the handler, the AC-7 fallback (`path` target plus `CRON_SECRET`) is mandatory; switch to it and note it in this spec, satisfies **AC-7**, **AC-15**.
2. Extract `applyTransition` from `applyCheckoutEvent` with no behavior change; existing webhook tests pass untouched, satisfies **AC-14**.
3. Thin thread, expired case end to end: stale order query (sessionless, then pending, then processing, cap 50, 240 second deadline, `maxDuration = 300`), the own session check under the lock, `sweepEventFor` for `expired`, per order Stripe read then locked transaction through `planTransition` and `applyTransition`, cache invalidation, `run` and `applied` logs, flush; unit tests for `sweepEventFor` and DB tests with a fake Stripe for the happy path, the race and the second run, satisfies **AC-1**, **AC-2**, **AC-4**, **AC-8**, **AC-9**.
4. Widen to every Stripe state: paid, PaymentIntent succeeded, failed or canceled, in flight, mismatch to `needs_review` (reported with `path` `checkout_sweep` after commit), open sessions expired first, sessionless release; tests for each row of the state table, satisfies **AC-2**, **AC-3**, **AC-5**, **AC-6**.
5. Failure and alerting: per order Stripe errors (`order_failed`), run failure (`failed`), `stuck` decided in the run loop after any outcome, with its fingerprint (pinned in `tests/log-fingerprints.test.ts`), `log.monitor` with the Sentry check in (and `tests/log-guard.test.ts` still green), satisfies **AC-10**, **AC-11**, **AC-12**.
6. Close out: the `/admin/stock` note, AGENTS.md checkout rules, the `docs/deployment.md` section (enable on preview, invoke, alert rules for `checkout_sweep.stuck` and the cron monitor, PaymentIntents read on each key), then the owner steps in Sentry and Stripe, and a production `vercel schedules invoke` to watch one real run, satisfies **AC-13**, **AC-14**, **AC-15**.

## Consequences

**Positive**:
- Stock held by a lost webhook, a crash mid checkout or a failed best effort release comes back within about 30 minutes, with no manual step.
- A payment whose webhook was lost still ends `paid` and gets its address, so it can ship.
- The rules stay in one place: the sweep adds no new transition, only a new source of the same facts.
- A dead sweep is noticed (cron monitor), and so is an order it can't settle (`stuck`).

**Negative / tradeoffs**:
- "Only the webhook sets `paid`" becomes "only verified Stripe data sets `paid`". The webhook is no longer the single entry point to that write, though the write itself is still one function.
- Vercel Schedules is in beta, and the private target is documented for plain functions; step 1 may push the build to the `CRON_SECRET` fallback, which is a public route behind a secret.
- On Hobby the run can start up to 15 minutes late (jitter), so units can stay held up to about 45 minutes past expiry in the worst case.
- `processing` orders are re-read from Stripe every 15 minutes until they settle (bank debits can take days). Each stale order costs one retrieve (with `expand: ["payment_intent"]`), plus one expire call for an `open` session. Cheap at today's volume.
- With the client's 20 second timeout and one retry, a slow Stripe can make one order take about 40 seconds or more, so a run may handle far fewer than 50 orders before its 240 second deadline; the rest wait for the next run.
- Stuck and failing orders log on every run until fixed. Sentry groups them into one issue per order, but the logs repeat.
- A sweep change writes no `stripe_events` row, so "which events did we process" no longer covers every change; the `checkout_sweep.applied` log line does.
- One more Sentry monitor on the free plan, which may have a small monitor allowance.

**Neutral**:
- Previews share one Stripe sandbox, but the sweep only reads sessions its own orders point to, so previews never touch each other's checkouts.
- The webhook keeps its event dedupe; the sweep relies on status guards. Both were already the second layer of idempotency.

## Follow-up

- [ ] Confirm in build step 1 that a Next.js App Router route can be a private `schedule/v1beta` function target, and record the build output path (or the switch to the fallback) here.
- [ ] Confirm the Sentry free plan allows a cron monitor alongside the uptime monitor; if not, decide with `/architect` between dropping the heartbeat and relying on `checkout_sweep.stuck`.
- [ ] Update the AGENTS.md Checkout section ("Nothing outside the webhook sets `paid`", the webhook bullets) in the build PR, per AC-14.
- [ ] The admin orders & fulfilment spec (scope #5) should reuse `sweepOrder` for its "close a stale open order by hand" action, so the per order logic exists once.
