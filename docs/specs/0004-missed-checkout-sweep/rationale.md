# 0004. Rationale: missed checkout sweep

The decision record behind [index.md](index.md). `/develop` builds from `index.md`; this file is the why.

## Context

Checkout takes stock the moment an order is created (`pending`) and keeps it while the shopper is on Stripe's page. The stock comes back only when something closes the order: the webhook's `checkout.session.expired` or `async_payment_failed` event, the shopper's cancel link, or the shopper starting another checkout. Each of those can fail to happen. Stripe stops retrying a webhook after about 3 days, the endpoint can be misconfigured after a deploy, the process can crash between reserving stock and saving the session id, and `openCheckoutSession` releases on a best effort basis in some error paths. When all of them miss, the units stay off sale indefinitely and `/admin/stock` can only show them as "past expiry".

The same gap affects money, not just stock. If the `completed` or `async_payment_succeeded` event is lost, an order Stripe charged stays `pending` or `processing` in our records. It never gets its shipping address, never shows as paid to the shopper, and never enters fulfilment. Issue #11 records this and says it must be closed before the store takes real orders.

The forces: the store runs on Vercel's Hobby plan, so scheduled work can run at most every 15 minutes, with up to 15 minutes of jitter. Previews share one Stripe sandbox while each has its own database. The checkout code already has strong idempotency (status guards, `stock_released_at`, row locks) and one pure function, `planTransition`, that decides every order change from Stripe facts. AGENTS.md states that nothing outside the webhook sets `paid`, and that Sentry is imported only by the logger. Volume today is a handful of orders a day.

Without a decision, every missed webhook becomes a manual fix in Drizzle Studio and the Stripe Dashboard, and a paid order can go unshipped with nobody noticing.

## Options considered

### Option 1: Per order session check on a private Vercel Schedules function (chosen)

A scheduled function selects stale orders from our own database, retrieves each one's Checkout Session and PaymentIntent from Stripe, maps that state to the webhook event it stands for, and applies it through `planTransition` and the webhook's extracted write code.

**Pros**:
- Touches only our own orders, so the shared preview sandbox is a non issue.
- Reuses `planTransition` and the single `paid` write, so the sweep can't invent a transition.
- Handles every case, including sessionless orders and sessions Stripe never expired.
- Private target: no URL, no secret to rotate.

**Cons**:
- `paid` can now be set from an API read, not only from a signed event.
- Schedules is in beta, and a Next.js route as a private target is unproven.
- One or two Stripe calls per stale order per run.

### Option 2: Replay recent Stripe events

The scheduled job lists the last few days of `checkout.session.*` events from Stripe's Events API and feeds each through `applyCheckoutEvent`, deduped by `stripe_events`.

**Pros**:
- The webhook code stays the literal single path; every change still has an event id.
- No new mapping from session state to events.

**Cons**:
- In the shared dev sandbox each preview sees every other preview's events, producing `order_not_found` noise and `stripe_events` rows for orders it doesn't own.
- Doesn't cover sessionless orders, or a session Stripe hasn't expired yet.
- Events are only listable for 30 days, and the job must page through all of them each run.

### Option 3: GitHub Actions cron calling a secret protected route

Scheduling moves to a GitHub workflow that calls a public route with a bearer secret; the sweep logic is the same as Option 1.

**Pros**:
- No beta platform feature; GitHub schedules are familiar and free.
- Runs can be triggered by hand from the Actions tab.

**Cons**:
- GitHub delays or drops scheduled runs under load, and disables them on inactive repos.
- The route is public, protected only by a static secret held in two places.
- A second system to watch for the store's money path.

### Option 4: Stop at `processing` and leave `paid` to a person

The sweep releases expired orders but, for a paid session, only moves the order to `processing` and alerts; a person resends the event from the Stripe Dashboard.

**Pros**:
- Keeps "only the webhook sets `paid`" literally true.

**Cons**:
- Every lost payment event becomes manual work, and a `processing` order can wait days for someone to notice.
- The order still lacks its address until the resend.

## Rationale

The problem is that our record can drift from Stripe's, and the fix is to read Stripe's record for exactly the orders that look stale. Option 1 does that with the least new surface: it selects from our own database (so the shared sandbox and the 30 day event window stop mattering, which rules out Option 2), and it feeds the facts into the same `planTransition` that already handles duplicates, out of order delivery and mismatches. The sweep adds a source of facts, not a new set of rules.

Setting `paid` from an API read is the one real change of principle. A session retrieved with our secret key, server to server, is as trustworthy as a signed event; both are Stripe's own record. The value is in having one writer of `paid`, and that holds: the write moves into `applyTransition`, used by both callers. Option 4 keeps the old wording but leaves a charged customer's order stuck until someone notices, which is the failure this feature exists to prevent.

Vercel Schedules beats a GitHub cron (Option 3) because it runs where the code and secrets already are, and its private target removes the public route entirely. Its beta status is the main risk, so the build proves it first and has a decided fallback (a Schedules path target behind `CRON_SECRET`) rather than a stall. The hourly cadence is a database cost choice, not a platform limit (Hobby allows every 15 minutes). Neon's free plan includes 100 CU-hours a month per project, the owner's target is 50, and each run that queries the database keeps the 0.25 CU compute awake for at least 5 minutes. With no other traffic that is about 60 CU-hours a month at every 15 minutes, 30 at every 30 minutes and 15 at hourly. The cost is that abandoned stock can stay held up to about 45 minutes longer than with a 15 minute schedule. The 15 minute grace lets the webhook, which usually lands in seconds, act first; the sweep and webhook may still race safely, because the decision is always remade under the order's row lock.

The rest are small calls made to keep the sweep quiet and safe. No schema change, because the existing guards already make every change apply once, and run history belongs in the logs. A cap of 50 with `pending` first keeps runs short and stops a backlog of slow bank debits from starving fresh releases. A per order Stripe error is skipped, not fatal, so one bad session can't block every other release. A Sentry cron monitor catches the failure that matters most here, the sweep silently not running, and `checkout_sweep.stuck` catches orders it runs on but can't settle. A "paid by the sweep" alert was left out on purpose: it would page for something that already fixed itself.

### Recommendations made while writing

- **Stuck thresholds**: `processing` over 7 days (chosen in the interview) and `pending` over 2 hours past expiry. Two hours past expiry means two or three hourly runs have already tried, enough to ride out a short Stripe blip without paging. Runner up: count failures per order, which needs a column.
- **Run log shape**: one `run` line with `count`, plus one `applied` line per changed order, using only existing allowlisted fields. Runner up: new count fields per outcome, which means growing the allowlist for a summary the per order lines already give.
- **Where the code lives**: the run and per order logic in a new `src/lib/checkout-sweep.ts`, the pure mapping in `checkout-core.ts`, the shared write in `checkout-webhook.ts`. Runner up: extending `closeCheckout`, which ends orders as `cancelled` and reports as the shopper's cancel path, so the history would read wrong.
- **Open sessions**: expire them at Stripe first, then use the returned session, the same pattern as `closeCheckout`. Runner up: leave them for the next run, which can hold stock past expiry indefinitely if Stripe never expires them.
