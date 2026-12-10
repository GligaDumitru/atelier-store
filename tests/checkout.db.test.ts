// Stock reservation and release against a real database: the row locks,
// conditional updates and constraints that unit tests can't exercise.
// Stripe is never called: `getStripe` returns the fake below, so the paths
// that depend on Stripe's answers run against real rows. Opt-in because it
// writes rows:
//
//   RUN_DB_TESTS=1 npm run test
//
// Point DATABASE_URL at a dev or Neon branch database, never production.
// Everything it creates (a user, a product, orders) is deleted afterwards.

import { randomBytes, randomUUID } from "node:crypto";
import { config } from "dotenv";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

const stripe = vi.hoisted(() => ({
  create: vi.fn(),
  expire: vi.fn(),
  retrieve: vi.fn(),
}));
vi.mock("@/lib/stripe", () => ({
  appOrigin: () => "http://127.0.0.1:3000",
  getStripe: () => ({ checkout: { sessions: stripe } }),
}));

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const enabled = process.env.RUN_DB_TESTS === "1";

// Spies on the logger are per test; the real logger is restored after each.
afterEach(() => {
  vi.restoreAllMocks();
});
const runId = randomBytes(4).toString("hex");
const slug = `checkout-test-${runId}`;
const PRICE = 12345;

type Checkout = typeof import("@/lib/checkout");
let checkout: Checkout;
let webhook: typeof import("@/lib/checkout-webhook");
let log: typeof import("@/lib/log").log;
let db: typeof import("@/db").db;
let schema: typeof import("@/db/schema");
let drizzle: typeof import("drizzle-orm");

const users: {
  id: string;
  name: string;
  email: string;
  role: "customer";
  createdAt: Date;
}[] = [];

const makeUser = async (label: string) => {
  const user = {
    id: randomUUID(),
    name: label,
    email: `checkout-test+${runId}-${label}@example.test`,
    role: "customer" as const,
    createdAt: new Date(),
  };
  await db
    .insert(schema.user)
    .values({ id: user.id, name: user.name, email: user.email });
  users.push(user);
  return user;
};

const stock = async () =>
  (await db.query.products.findFirst({
    columns: { stockQuantity: true },
    where: drizzle.eq(schema.products.slug, slug),
  }))!.stockQuantity;

const bag = (quantity: number) => ({ lines: [{ slug, size: null, quantity }] });

/** Deletes test orders, then test users and products — oldest runs too. */
async function sweep(olderThan?: Date) {
  const { and, eq, inArray, like, lt } = drizzle;
  const testUsers = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(
      and(
        like(schema.user.email, "checkout-test+%@example.test"),
        olderThan
          ? lt(schema.user.createdAt, olderThan)
          : eq(schema.user.email, schema.user.email),
      ),
    );
  const ids = testUsers.map((row) => row.id);
  if (ids.length > 0) {
    await db.delete(schema.orders).where(inArray(schema.orders.userId, ids));
    await db.delete(schema.user).where(inArray(schema.user.id, ids));
  }
}

// Each test runs several transactions over the network; the 5 s default is
// too tight and a timed-out test keeps running into the next one.
describe.skipIf(!enabled)(
  "checkout reservation against the database",
  { timeout: 30_000 },
  () => {
    beforeAll(async () => {
      drizzle = await import("drizzle-orm");
      ({ db } = await import("@/db"));
      schema = await import("@/db/schema");
      checkout = await import("@/lib/checkout");
      webhook = await import("@/lib/checkout-webhook");
      ({ log } = await import("@/lib/log"));

      // Earlier cancelled runs: only leftovers over an hour old.
      await sweep(new Date(Date.now() - 60 * 60 * 1000));
      await db
        .delete(schema.products)
        .where(
          drizzle.and(
            drizzle.like(schema.products.slug, "checkout-test-%"),
            drizzle.lt(
              schema.products.createdAt,
              new Date(Date.now() - 60 * 60 * 1000),
            ),
          ),
        );

      const category = await db.query.categories.findFirst({
        columns: { id: true },
      });
      if (!category)
        throw new Error("Seed the catalogue first (npm run db:seed)");
      await db.insert(schema.products).values({
        slug,
        name: "Checkout Test Item",
        priceCents: PRICE,
        categoryId: category.id,
        description: "Created by tests/checkout.db.test.ts",
        stockQuantity: 1,
      });
    });

    afterAll(async () => {
      if (!db) return;
      const ids = users.map((user) => user.id);
      if (ids.length > 0) {
        await db
          .delete(schema.orders)
          .where(drizzle.inArray(schema.orders.userId, ids));
        await db
          .delete(schema.user)
          .where(drizzle.inArray(schema.user.id, ids));
      }
      const product = await db.query.products.findFirst({
        columns: { id: true },
        where: drizzle.eq(schema.products.slug, slug),
      });
      if (product) {
        await db
          .delete(schema.stockMovements)
          .where(drizzle.eq(schema.stockMovements.productId, product.id));
      }
      await db
        .delete(schema.products)
        .where(drizzle.eq(schema.products.slug, slug));
      await db
        .delete(schema.stripeEvents)
        .where(drizzle.like(schema.stripeEvents.id, `evt_test_${runId}_%`));
    });

    it("sells the last unit exactly once under concurrent checkouts", async () => {
      const [a, b] = [await makeUser("a"), await makeUser("b")];
      const results = await Promise.allSettled([
        checkout.reserveOrder(a, bag(1)),
        checkout.reserveOrder(b, bag(1)),
      ]);

      const won = results.filter((r) => r.status === "fulfilled");
      const lost = results.filter((r) => r.status === "rejected");
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect((lost[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        checkout.CheckoutRefusal,
      );
      expect(await stock()).toBe(0);

      // Priced from the database row, snapshot written.
      const order = (
        won[0] as PromiseFulfilledResult<
          Awaited<ReturnType<Checkout["reserveOrder"]>>
        >
      ).value;
      const row = await db.query.orders.findFirst({
        where: drizzle.eq(schema.orders.id, order.id),
        with: { items: true },
      });
      expect(row).toMatchObject({
        status: "pending",
        subtotalCents: PRICE,
        totalCents: PRICE,
        currency: "usd",
      });
      expect(row!.items).toMatchObject([
        { slug, unitPriceCents: PRICE, quantity: 1, lineTotalCents: PRICE },
      ]);

      // Releasing twice returns the stock once.
      expect(await checkout.releaseOrder(order.id, "cancelled")).toEqual([
        slug,
      ]);
      expect(await checkout.releaseOrder(order.id, "expired")).toEqual([]);
      expect(await stock()).toBe(1);

      // Both moves are in the stock log, tied to the order; the release once.
      const moves = await db
        .select({
          delta: schema.stockMovements.delta,
          quantityAfter: schema.stockMovements.quantityAfter,
          reason: schema.stockMovements.reason,
          orderId: schema.stockMovements.orderId,
        })
        .from(schema.stockMovements)
        .innerJoin(
          schema.products,
          drizzle.eq(schema.stockMovements.productId, schema.products.id),
        )
        .where(drizzle.eq(schema.products.slug, slug))
        .orderBy(schema.stockMovements.id);
      expect(moves).toEqual([
        { delta: -1, quantityAfter: 0, reason: "reserve", orderId: order.id },
        { delta: 1, quantityAfter: 1, reason: "release", orderId: order.id },
      ]);
      const released = await db.query.orders.findFirst({
        where: drizzle.eq(schema.orders.id, order.id),
      });
      expect(released).toMatchObject({ status: "cancelled" });
      expect(released!.stockReleasedAt).not.toBeNull();
    });

    it("refuses more than is in stock and leaves stock untouched", async () => {
      const user = await makeUser("c");
      await expect(checkout.reserveOrder(user, bag(2))).rejects.toBeInstanceOf(
        checkout.CheckoutRefusal,
      );
      expect(await stock()).toBe(1);
    });

    it("allows one open checkout per shopper", async () => {
      await db
        .update(schema.products)
        .set({ stockQuantity: 5 })
        .where(drizzle.eq(schema.products.slug, slug));
      const user = await makeUser("d");
      const first = await checkout.reserveOrder(user, bag(1));
      await expect(checkout.reserveOrder(user, bag(1))).rejects.toThrow(
        /already have a checkout/,
      );
      // The refused attempt rolled back its stock decrement.
      expect(await stock()).toBe(4);

      const sessionless = {
        id: first.id,
        userId: user.id,
        totalCents: first.totalCents,
        currency: first.currency,
        stripeCheckoutSessionId: null,
      };
      // A fresh order without a session may still be waiting on Stripe in
      // another request: it is left alone.
      expect(
        await checkout.closeCheckout({ ...sessionless, createdAt: new Date() }),
      ).toEqual({ outcome: "open", slugs: [] });
      expect(await stock()).toBe(4);

      // One abandoned mid-creation (old, still no session) is released.
      const old = new Date(Date.now() - 10 * 60 * 1000);
      expect(
        await checkout.closeCheckout({ ...sessionless, createdAt: old }),
      ).toEqual({ outcome: "released", slugs: [slug] });
      expect(await stock()).toBe(5);
      await expect(checkout.reserveOrder(user, bag(1))).resolves.toMatchObject({
        totalCents: PRICE,
      });
    });

    it("never cancels an order whose session was saved after it was read", async () => {
      await db
        .update(schema.products)
        .set({ stockQuantity: 5 })
        .where(drizzle.eq(schema.products.slug, slug));
      const user = await makeUser("race");
      const order = await checkout.reserveOrder(user, bag(1));
      // Request B read the order with no session; request A then saved one.
      await db
        .update(schema.orders)
        .set({ stripeCheckoutSessionId: `cs_test_${runId}_race` })
        .where(drizzle.eq(schema.orders.id, order.id));

      const stale = {
        id: order.id,
        userId: user.id,
        totalCents: order.totalCents,
        currency: order.currency,
        stripeCheckoutSessionId: null,
        createdAt: new Date(Date.now() - 10 * 60 * 1000),
      };
      expect(await checkout.closeCheckout(stale)).toEqual({
        outcome: "open",
        slugs: [],
      });
      const row = await db.query.orders.findFirst({
        where: drizzle.eq(schema.orders.id, order.id),
      });
      expect(row).toMatchObject({ status: "pending", stockReleasedAt: null });
      expect(await stock()).toBe(4);
      await checkout.releaseOrder(order.id, "cancelled");
    });

    it("finds a recent paid order whose items are still in the bag", async () => {
      await db
        .update(schema.products)
        .set({ stockQuantity: 5 })
        .where(drizzle.eq(schema.products.slug, slug));
      const user = await makeUser("recent");
      const order = await checkout.reserveOrder(user, bag(2));
      await db
        .update(schema.orders)
        .set({
          status: "paid",
          paidAt: new Date(),
          stripePaymentIntentId: `pi_test_${runId}_recent`,
        })
        .where(drizzle.eq(schema.orders.id, order.id));

      expect(await checkout.findRecentPurchaseInCart(user.id, bag(2))).toBe(
        order.id,
      );
      // Bag already emptied of those items (or fewer of them): no warning.
      expect(
        await checkout.findRecentPurchaseInCart(user.id, bag(1)),
      ).toBeNull();
      expect(
        await checkout.findRecentPurchaseInCart(user.id, { lines: [] }),
      ).toBeNull();
    });

    describe("webhook events", () => {
      let n = 0;
      const event = (
        type:
          | "checkout.session.completed"
          | "checkout.session.expired"
          | "checkout.session.async_payment_succeeded"
          | "checkout.session.async_payment_failed",
        order: { id: string; totalCents: number },
        sessionId: string,
        paymentStatus = "paid",
        id = `evt_test_${runId}_${++n}`,
        extra: Record<string, unknown> = {},
      ) =>
        ({
          id,
          type,
          data: {
            object: {
              id: sessionId,
              client_reference_id: order.id,
              metadata: { order_id: order.id },
              amount_total: order.totalCents,
              currency: "usd",
              payment_status: paymentStatus,
              payment_intent: `pi_test_${runId}_${n}`,
              collected_information: null,
              ...extra,
            },
          },
        }) as unknown as Parameters<typeof webhook.applyCheckoutEvent>[0];

      const withSession = async (order: { id: string }, sessionId: string) =>
        db
          .update(schema.orders)
          .set({ stripeCheckoutSessionId: sessionId })
          .where(drizzle.eq(schema.orders.id, order.id));
      const statusOf = async (id: string) =>
        (await db.query.orders.findFirst({
          where: drizzle.eq(schema.orders.id, id),
        }))!;

      /**
       * Paid, processing and flagged orders keep their units; this puts the
       * stock back once the test ends, so later tests can still reserve.
       */
      const keepStock = async () => {
        const before = await stock();
        onTestFinished(async () => {
          await db
            .update(schema.products)
            .set({ stockQuantity: before })
            .where(drizzle.eq(schema.products.slug, slug));
        });
      };

      it("marks paid once, ignores the redelivery, and never regresses", async () => {
        await db
          .update(schema.products)
          .set({ stockQuantity: 5 })
          .where(drizzle.eq(schema.products.slug, slug));
        const user = await makeUser("w1");
        const order = await checkout.reserveOrder(user, bag(2));
        const sessionId = `cs_test_${runId}_w1`;
        await withSession(order, sessionId);

        const completed = event("checkout.session.completed", order, sessionId);
        expect(await webhook.applyCheckoutEvent(completed)).toMatchObject({
          outcome: "paid",
        });
        expect(await webhook.applyCheckoutEvent(completed)).toMatchObject({
          outcome: "duplicate",
        });

        const paid = await statusOf(order.id);
        expect(paid).toMatchObject({
          status: "paid",
          stripePaymentStatus: "paid",
        });
        expect(paid.paidAt).not.toBeNull();
        expect(paid.stripePaymentIntentId).toMatch(/^pi_test_/);

        // A late "expired" can't undo the payment or restock.
        expect(
          await webhook.applyCheckoutEvent(
            event("checkout.session.expired", order, sessionId, "unpaid"),
          ),
        ).toMatchObject({ outcome: "none" });
        expect((await statusOf(order.id)).status).toBe("paid");
        expect(await stock()).toBe(3);
      });

      it("restocks an expired checkout exactly once", async () => {
        await db
          .update(schema.products)
          .set({ stockQuantity: 5 })
          .where(drizzle.eq(schema.products.slug, slug));
        const user = await makeUser("w2");
        const order = await checkout.reserveOrder(user, bag(2));
        const sessionId = `cs_test_${runId}_w2`;
        await withSession(order, sessionId);
        expect(await stock()).toBe(3);

        const expired = event(
          "checkout.session.expired",
          order,
          sessionId,
          "unpaid",
        );
        await Promise.all([
          webhook.applyCheckoutEvent(expired),
          webhook.applyCheckoutEvent(expired),
        ]);
        // A different event id with the same effect (e.g. Stripe resend).
        await webhook.applyCheckoutEvent(
          event("checkout.session.expired", order, sessionId, "unpaid"),
        );

        expect(await stock()).toBe(5);
        expect((await statusOf(order.id)).status).toBe("expired");
      });

      it("flags payment for an order whose stock was already returned", async () => {
        const user = await makeUser("w3");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w3`;
        await withSession(order, sessionId);
        await checkout.releaseOrder(order.id, "cancelled");
        const report = vi.spyOn(log, "error");

        // The details come back for the route to report after commit; nothing
        // is reported from inside the transaction.
        expect(
          await webhook.applyCheckoutEvent(
            event("checkout.session.completed", order, sessionId),
          ),
        ).toMatchObject({
          outcome: "review",
          orderId: order.id,
          review: {
            reason: "payment received for cancelled order",
            userId: user.id,
            sessionId,
          },
        });
        expect(report).not.toHaveBeenCalled();
        expect((await statusOf(order.id)).status).toBe("needs_review");
      });

      it("flags payment on a session the order no longer points to", async () => {
        const user = await makeUser("w4");
        const order = await checkout.reserveOrder(user, bag(1));
        await withSession(order, `cs_test_${runId}_w4_current`);

        expect(
          await webhook.applyCheckoutEvent(
            event(
              "checkout.session.completed",
              order,
              `cs_test_${runId}_w4_old`,
            ),
          ),
        ).toMatchObject({ outcome: "review" });
        expect((await statusOf(order.id)).status).toBe("needs_review");
      });

      it("returns warnings for the route to log after commit, logging nothing itself", async () => {
        const warn = vi.spyOn(log, "warn");
        await keepStock();
        const user = await makeUser("w4w");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w4w`;
        await withSession(order, sessionId);

        expect(
          await webhook.applyCheckoutEvent(
            event(
              "checkout.session.completed",
              order,
              sessionId,
              "paid",
              undefined,
              { client_reference_id: null, metadata: {} },
            ),
          ),
        ).toMatchObject({
          outcome: "unknown-order",
          warning: { event: "stripe_webhook.no_order_id" },
        });

        const missing = { id: randomUUID(), totalCents: order.totalCents };
        expect(
          await webhook.applyCheckoutEvent(
            event("checkout.session.completed", missing, sessionId),
          ),
        ).toMatchObject({
          outcome: "unknown-order",
          warning: {
            event: "stripe_webhook.order_not_found",
            orderId: missing.id,
          },
        });

        // Paid with no address: stored, and the warning comes back with it.
        expect(
          await webhook.applyCheckoutEvent(
            event("checkout.session.completed", order, sessionId),
          ),
        ).toMatchObject({
          outcome: "paid",
          warning: {
            event: "stripe_webhook.missing_shipping",
            orderId: order.id,
          },
        });
        expect((await statusOf(order.id)).status).toBe("paid");
        expect(warn).not.toHaveBeenCalled();
      });

      it("returns no warning for a paid event that carries the address", async () => {
        await keepStock();
        const user = await makeUser("w4a");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w4a`;
        await withSession(order, sessionId);
        const result = await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            order,
            sessionId,
            "paid",
            undefined,
            {
              collected_information: {
                shipping_details: address("4 Stored St"),
              },
            },
          ),
        );
        expect(result).toMatchObject({ outcome: "paid" });
        expect(result.warning).toBeUndefined();
      });

      it("warns about a missing address when a delayed payment completes", async () => {
        await keepStock();
        const user = await makeUser("w4p");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w4p`;
        await withSession(order, sessionId);

        // Completed but unpaid (a delayed method): the order moves to
        // processing, and the missing address is still worth a warning.
        expect(
          await webhook.applyCheckoutEvent(
            event("checkout.session.completed", order, sessionId, "unpaid"),
          ),
        ).toMatchObject({
          outcome: "processing",
          warning: {
            event: "stripe_webhook.missing_shipping",
            orderId: order.id,
          },
        });
        expect((await statusOf(order.id)).status).toBe("processing");
      });

      it("warns only once when Stripe redelivers the same event", async () => {
        await keepStock();
        const user = await makeUser("w4d");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w4d`;
        await withSession(order, sessionId);
        const completed = event("checkout.session.completed", order, sessionId);

        expect(await webhook.applyCheckoutEvent(completed)).toMatchObject({
          outcome: "paid",
          warning: { event: "stripe_webhook.missing_shipping" },
        });
        const again = await webhook.applyCheckoutEvent(completed);
        expect(again).toMatchObject({ outcome: "duplicate" });
        expect(again.warning).toBeUndefined();

        const noId = event(
          "checkout.session.completed",
          order,
          sessionId,
          "paid",
          undefined,
          { client_reference_id: null, metadata: {} },
        );
        expect((await webhook.applyCheckoutEvent(noId)).warning).toBeDefined();
        const noIdAgain = await webhook.applyCheckoutEvent(noId);
        expect(noIdAgain).toMatchObject({ outcome: "duplicate" });
        expect(noIdAgain.warning).toBeUndefined();
      });

      it("doesn't warn about the address of a payment it flags for review", async () => {
        await keepStock();
        const user = await makeUser("w4r");
        const order = await checkout.reserveOrder(user, bag(1));
        await withSession(order, `cs_test_${runId}_w4r_current`);

        // Paid on a replaced session: flagged, and the address that session
        // lacks isn't this order's, so there is nothing to warn about.
        const result = await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            order,
            `cs_test_${runId}_w4r_old`,
          ),
        );
        expect(result).toMatchObject({
          outcome: "review",
          review: { reason: "payment on a superseded session" },
        });
        expect(result.warning).toBeUndefined();
      });

      const address = (line1: string) => ({
        name: "Ada Shopper",
        address: {
          line1,
          line2: null,
          city: "Boston",
          state: "MA",
          postal_code: "02110",
          country: "US",
        },
      });

      it("reads the address from older API versions' payloads too", async () => {
        const user = await makeUser("w5");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w5`;
        await withSession(order, sessionId);
        await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            order,
            sessionId,
            "paid",
            undefined,
            {
              shipping_details: address("1 Legacy St"),
            },
          ),
        );
        expect((await statusOf(order.id)).shipping).toMatchObject({
          name: "Ada Shopper",
          address: { line1: "1 Legacy St" },
        });
      });

      it("leaves the order's record alone when a replaced session is flagged", async () => {
        const user = await makeUser("w6");
        const order = await checkout.reserveOrder(user, bag(1));
        const current = `cs_test_${runId}_w6_current`;
        await withSession(order, current);
        await db
          .update(schema.orders)
          .set({
            stripePaymentStatus: "unpaid",
            shipping: {
              name: "Kept",
              address: {
                line1: "1 Kept St",
                line2: null,
                city: null,
                state: null,
                postalCode: null,
                country: "US",
              },
            },
          })
          .where(drizzle.eq(schema.orders.id, order.id));

        await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            order,
            `cs_test_${runId}_w6_old`,
            "paid",
            undefined,
            {
              collected_information: {
                shipping_details: address("9 Other St"),
              },
            },
          ),
        );
        const flagged = await statusOf(order.id);
        expect(flagged).toMatchObject({
          status: "needs_review",
          stripePaymentStatus: "unpaid",
          stripePaymentIntentId: null,
          shipping: { name: "Kept", address: { line1: "1 Kept St" } },
        });
      });

      it("never erases a stored address when the order's own session is flagged", async () => {
        const user = await makeUser("w7");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w7`;
        await withSession(order, sessionId);
        await db
          .update(schema.orders)
          .set({
            shipping: {
              name: "Kept",
              address: {
                line1: "1 Kept St",
                line2: null,
                city: null,
                state: null,
                postalCode: null,
                country: "US",
              },
            },
          })
          .where(drizzle.eq(schema.orders.id, order.id));

        // Amount mismatch on the order's own session, with no address on it.
        await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            { ...order, totalCents: order.totalCents + 1 },
            sessionId,
          ),
        );
        expect(await statusOf(order.id)).toMatchObject({
          status: "needs_review",
          shipping: { name: "Kept" },
          stripePaymentStatus: "paid",
        });
      });

      it("keeps the address from completion when the later payment event has none", async () => {
        const user = await makeUser("w9");
        const order = await checkout.reserveOrder(user, bag(1));
        const sessionId = `cs_test_${runId}_w9`;
        await withSession(order, sessionId);
        // Delayed payment method: completed (unpaid, with address), then succeeded.
        await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            order,
            sessionId,
            "unpaid",
            undefined,
            {
              collected_information: {
                shipping_details: address("2 Delayed St"),
              },
              payment_intent: null,
            },
          ),
        );
        expect((await statusOf(order.id)).status).toBe("processing");
        await webhook.applyCheckoutEvent(
          event("checkout.session.async_payment_succeeded", order, sessionId),
        );
        expect(await statusOf(order.id)).toMatchObject({
          status: "paid",
          shipping: { address: { line1: "2 Delayed St" } },
        });
      });

      it("shows stock held by orders under review on the admin overview", async () => {
        const admin = await import("@/lib/admin");
        await db
          .update(schema.products)
          .set({ stockQuantity: 5 })
          .where(drizzle.eq(schema.products.slug, slug));
        // Earlier tests leave flagged orders on this product too: compare.
        const [before] = (await admin.listStock({ q: slug })).rows;
        const user = await makeUser("w8");
        const order = await checkout.reserveOrder(user, bag(2));
        const sessionId = `cs_test_${runId}_w8`;
        await withSession(order, sessionId);
        await webhook.applyCheckoutEvent(
          event(
            "checkout.session.completed",
            { ...order, totalCents: order.totalCents + 1 },
            sessionId,
          ),
        );
        const [after] = (await admin.listStock({ q: slug })).rows;
        expect(after.onHand).toBe(3);
        expect(after.reserved - before.reserved).toBe(2);
        expect(after.reservedUnderReview - before.reservedUnderReview).toBe(2);
        expect(after.reservedOverdue).toBe(before.reservedOverdue);
      });
    });
    describe("async payment failure", () => {
      it("returns the stock of a processing order whose delayed payment failed, once", async () => {
        await db
          .update(schema.products)
          .set({ stockQuantity: 5 })
          .where(drizzle.eq(schema.products.slug, slug));
        const user = await makeUser("af1");
        const order = await checkout.reserveOrder(user, bag(2));
        const sessionId = `cs_test_${runId}_af1`;
        await db
          .update(schema.orders)
          .set({ stripeCheckoutSessionId: sessionId, status: "processing" })
          .where(drizzle.eq(schema.orders.id, order.id));

        const failed = {
          id: `evt_test_${runId}_af1`,
          type: "checkout.session.async_payment_failed",
          data: {
            object: {
              id: sessionId,
              client_reference_id: order.id,
              metadata: { order_id: order.id },
              amount_total: order.totalCents,
              currency: "usd",
              payment_status: "unpaid",
              payment_intent: null,
              collected_information: null,
            },
          },
        } as unknown as Parameters<typeof webhook.applyCheckoutEvent>[0];
        expect(await webhook.applyCheckoutEvent(failed)).toMatchObject({
          outcome: "release",
          slugs: [slug],
        });
        expect(
          await webhook.applyCheckoutEvent({
            ...failed,
            id: `${failed.id}_again`,
          }),
        ).toMatchObject({ outcome: "none" });

        const row = await db.query.orders.findFirst({
          where: drizzle.eq(schema.orders.id, order.id),
        });
        expect(row).toMatchObject({ status: "failed" });
        expect(row!.stockReleasedAt).not.toBeNull();
        expect(await stock()).toBe(5);
        const releases = await db
          .select({
            delta: schema.stockMovements.delta,
            reason: schema.stockMovements.reason,
          })
          .from(schema.stockMovements)
          .where(drizzle.eq(schema.stockMovements.orderId, order.id));
        expect(releases).toEqual(
          expect.arrayContaining([{ delta: 2, reason: "release" }]),
        );
        expect(
          releases.filter((move) => move.reason === "release"),
        ).toHaveLength(1);
      });
    });

    describe("paths that depend on Stripe's answer", () => {
      beforeEach(() => {
        stripe.create.mockReset();
        stripe.expire.mockReset();
        stripe.retrieve.mockReset();
      });

      const orderRow = (id: string) =>
        db.query.orders.findFirst({ where: drizzle.eq(schema.orders.id, id) });
      const asOpen = (
        order: { id: string; totalCents: number; userId?: string },
        sessionId: string | null,
        createdAt = new Date(),
      ) => ({
        id: order.id,
        userId: order.userId ?? "unused-user-id",
        totalCents: order.totalCents,
        currency: "usd",
        stripeCheckoutSessionId: sessionId,
        createdAt,
      });
      const session = (
        order: { id: string; totalCents: number },
        overrides: Record<string, unknown> = {},
      ) => ({
        id: `cs_test_${runId}_${order.id.slice(0, 8)}`,
        url: "https://checkout.stripe.com/c/pay/test",
        client_reference_id: order.id,
        amount_total: order.totalCents,
        currency: "usd",
        status: "open",
        payment_status: "unpaid",
        payment_intent: null,
        expires_at: Math.floor(Date.now() / 1000) + 32 * 60,
        ...overrides,
      });

      describe("recordCompletedSession", () => {
        it("moves a matching completed session to processing, never paid", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("rc1"),
            bag(1),
          );
          const report = vi.spyOn(log, "error");
          expect(
            await checkout.recordCompletedSession(
              asOpen(order, null),
              session(order, {
                status: "complete",
                payment_status: "paid",
                payment_intent: `pi_test_${runId}_rc1`,
              }) as never,
              "checkout_complete",
            ),
          ).toEqual({ flagged: false });
          expect(report).not.toHaveBeenCalled();
          expect(await orderRow(order.id)).toMatchObject({
            status: "processing",
            stripePaymentStatus: "paid",
            stripePaymentIntentId: `pi_test_${runId}_rc1`,
            paidAt: null,
          });
        });

        it("flags a completed session that charged a different amount, and reports it once stored", async () => {
          const user = await makeUser("rc2");
          const order = await checkout.reserveOrder(user, bag(1));
          const report = vi.spyOn(log, "error");
          const flush = vi.spyOn(log, "flush");
          const mismatched = session(order, {
            status: "complete",
            amount_total: order.totalCents + 1,
          }) as never;

          expect(
            await checkout.recordCompletedSession(
              asOpen({ ...order, userId: user.id }, null),
              mismatched,
              "checkout_complete",
            ),
          ).toEqual({ flagged: true });
          expect((await orderRow(order.id))!.status).toBe("needs_review");
          expect(report).toHaveBeenCalledTimes(1);
          expect(report).toHaveBeenCalledWith(
            "order.needs_review",
            {
              orderId: order.id,
              reason: "completed session does not match order",
              userId: user.id,
              sessionId: `cs_test_${runId}_${order.id.slice(0, 8)}`,
              path: "checkout_complete",
            },
            undefined,
            { fingerprint: [order.id] },
          );
          expect(flush).toHaveBeenCalledWith(2000);

          // Seen again (a second visit, or the webhook got there first): the
          // guarded update matches nothing, so no second alert.
          expect(
            await checkout.recordCompletedSession(
              asOpen({ ...order, userId: user.id }, null),
              mismatched,
              "checkout_complete",
            ),
          ).toEqual({ flagged: false });
          expect(report).toHaveBeenCalledTimes(1);
        });

        it("ignores a session that isn't complete, and orders past pending", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("rc3"),
            bag(1),
          );
          await checkout.recordCompletedSession(
            asOpen(order, null),
            session(order, { status: "open" }) as never,
            "checkout_complete",
          );
          expect((await orderRow(order.id))!.status).toBe("pending");

          await checkout.releaseOrder(order.id, "cancelled");
          await checkout.recordCompletedSession(
            asOpen(order, null),
            session(order, { status: "complete" }) as never,
            "checkout_complete",
          );
          expect((await orderRow(order.id))!.status).toBe("cancelled");
        });
      });

      describe("closeCheckout with a Stripe session", () => {
        it("restocks once Stripe confirms the session expired", async () => {
          await db
            .update(schema.products)
            .set({ stockQuantity: 5 })
            .where(drizzle.eq(schema.products.slug, slug));
          const order = await checkout.reserveOrder(
            await makeUser("cc1"),
            bag(2),
          );
          const sessionId = `cs_test_${runId}_cc1`;
          stripe.expire.mockResolvedValue({ id: sessionId, status: "expired" });

          expect(
            await checkout.closeCheckout(asOpen(order, sessionId)),
          ).toEqual({ outcome: "released", slugs: [slug] });
          expect(stripe.expire).toHaveBeenCalledWith(sessionId);
          expect((await orderRow(order.id))!.status).toBe("cancelled");
          expect(await stock()).toBe(5);
        });

        it("records a session paid in another tab instead of restocking", async () => {
          await db
            .update(schema.products)
            .set({ stockQuantity: 5 })
            .where(drizzle.eq(schema.products.slug, slug));
          const order = await checkout.reserveOrder(
            await makeUser("cc2"),
            bag(2),
          );
          const sessionId = `cs_test_${runId}_cc2`;
          // Expiring a completed session fails; Stripe is then asked what happened.
          stripe.expire.mockRejectedValue(new Error("session is complete"));
          stripe.retrieve.mockResolvedValue(
            session(order, {
              id: sessionId,
              status: "complete",
              payment_status: "paid",
            }),
          );

          expect(
            await checkout.closeCheckout(asOpen(order, sessionId)),
          ).toEqual({ outcome: "completed", slugs: [] });
          expect(stripe.retrieve).toHaveBeenCalledWith(sessionId);
          expect((await orderRow(order.id))!.status).toBe("processing");
          expect(await stock()).toBe(3);
        });

        it("leaves an order alone while its session is still open", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("cc3"),
            bag(1),
          );
          const sessionId = `cs_test_${runId}_cc3`;
          stripe.expire.mockRejectedValue(new Error("temporary"));
          stripe.retrieve.mockResolvedValue(
            session(order, { id: sessionId, status: "open" }),
          );
          expect(
            await checkout.closeCheckout(asOpen(order, sessionId)),
          ).toEqual({ outcome: "open", slugs: [] });
          expect((await orderRow(order.id))!.status).toBe("pending");
        });

        it("reports a mismatched session paid in another tab as flagged from the cancel path", async () => {
          const user = await makeUser("cc4");
          const order = await checkout.reserveOrder(user, bag(1));
          const sessionId = `cs_test_${runId}_cc4`;
          stripe.expire.mockRejectedValue(new Error("session is complete"));
          stripe.retrieve.mockResolvedValue(
            session(order, {
              id: sessionId,
              status: "complete",
              amount_total: order.totalCents + 1,
            }),
          );
          const report = vi.spyOn(log, "error");

          expect(
            await checkout.closeCheckout(
              asOpen({ ...order, userId: user.id }, sessionId),
            ),
          ).toEqual({ outcome: "completed", slugs: [] });
          expect((await orderRow(order.id))!.status).toBe("needs_review");
          expect(report).toHaveBeenCalledTimes(1);
          expect(report).toHaveBeenCalledWith(
            "order.needs_review",
            expect.objectContaining({
              orderId: order.id,
              userId: user.id,
              path: "checkout_cancel",
            }),
            undefined,
            { fingerprint: [order.id] },
          );
        });
      });

      describe("openCheckoutSession", () => {
        it("saves the session on the order and returns Stripe's URL", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os1"),
            bag(1),
          );
          const created = session(order);
          stripe.create.mockResolvedValue(created);

          expect(await checkout.openCheckoutSession(order)).toBe(created.url);
          const [params, options] = stripe.create.mock.calls[0];
          expect(params).toMatchObject({
            mode: "payment",
            client_reference_id: order.id,
            metadata: { order_id: order.id },
            line_items: [
              {
                quantity: 1,
                price_data: { currency: "usd", unit_amount: PRICE },
              },
            ],
            success_url:
              "http://127.0.0.1:3000/checkout/complete?session_id={CHECKOUT_SESSION_ID}",
            cancel_url: `http://127.0.0.1:3000/checkout/cancel?order=${order.id}`,
          });
          expect(params).not.toHaveProperty("payment_method_types");
          expect(options).toEqual({
            idempotencyKey: `checkout-session-${order.id}`,
          });
          expect((await orderRow(order.id))!.stripeCheckoutSessionId).toBe(
            created.id,
          );
        });

        it("returns the stock when Stripe refuses to create the session", async () => {
          await db
            .update(schema.products)
            .set({ stockQuantity: 5 })
            .where(drizzle.eq(schema.products.slug, slug));
          const order = await checkout.reserveOrder(
            await makeUser("os2"),
            bag(2),
          );
          stripe.create.mockRejectedValue(new Error("stripe down"));
          await expect(checkout.openCheckoutSession(order)).rejects.toThrow(
            "stripe down",
          );
          expect((await orderRow(order.id))!.status).toBe("cancelled");
          expect(await stock()).toBe(5);
        });

        it("doesn't replay a create Stripe plainly refused", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os2b"),
            bag(1),
          );
          stripe.create.mockRejectedValue(
            Object.assign(new Error("bad request"), {
              type: "StripeInvalidRequestError",
              statusCode: 400,
            }),
          );
          await expect(checkout.openCheckoutSession(order)).rejects.toThrow(
            "bad request",
          );
          expect(stripe.create).toHaveBeenCalledTimes(1);
          expect(stripe.expire).not.toHaveBeenCalled();
        });

        it("expires the session a timed out create made anyway", async () => {
          await db
            .update(schema.products)
            .set({ stockQuantity: 5 })
            .where(drizzle.eq(schema.products.slug, slug));
          const order = await checkout.reserveOrder(
            await makeUser("os2c"),
            bag(2),
          );
          const timeout = Object.assign(new Error("Request aborted"), {
            type: "StripeConnectionError",
          });
          const made = session(order);
          // The first call timed out, but Stripe made the session: the replay
          // under the same key returns it.
          stripe.create
            .mockRejectedValueOnce(timeout)
            .mockResolvedValueOnce(made);
          stripe.expire.mockResolvedValue({ ...made, status: "expired" });

          await expect(checkout.openCheckoutSession(order)).rejects.toBe(
            timeout,
          );
          const [[first, firstOptions], [replay, replayOptions]] =
            stripe.create.mock.calls;
          expect(replay).toBe(first);
          expect(replayOptions).toMatchObject({
            idempotencyKey: firstOptions.idempotencyKey,
            maxNetworkRetries: 0,
          });
          expect(stripe.expire).toHaveBeenCalledWith(made.id);
          expect((await orderRow(order.id))!.status).toBe("cancelled");
          expect(await stock()).toBe(5);
        });

        it("still cancels the order when the replay fails too", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os2d"),
            bag(1),
          );
          const timeout = Object.assign(new Error("Request aborted"), {
            type: "StripeConnectionError",
          });
          stripe.create.mockRejectedValue(timeout);
          await expect(checkout.openCheckoutSession(order)).rejects.toBe(
            timeout,
          );
          expect(stripe.create).toHaveBeenCalledTimes(2);
          expect(stripe.expire).not.toHaveBeenCalled();
          expect((await orderRow(order.id))!.status).toBe("cancelled");
        });

        it("replays after a Stripe server error too, under the same key", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os2e"),
            bag(1),
          );
          const serverError = Object.assign(new Error("api error"), {
            type: "StripeAPIError",
            statusCode: 500,
          });
          const made = session(order);
          stripe.create
            .mockRejectedValueOnce(serverError)
            .mockResolvedValueOnce(made);
          stripe.expire.mockResolvedValue({ ...made, status: "expired" });

          await expect(checkout.openCheckoutSession(order)).rejects.toBe(
            serverError,
          );
          expect(stripe.create).toHaveBeenCalledTimes(2);
          expect(stripe.create.mock.calls[1][1]).toMatchObject({
            idempotencyKey: `checkout-session-${order.id}`,
          });
          expect(stripe.expire).toHaveBeenCalledExactlyOnceWith(made.id);
          expect((await orderRow(order.id))!.status).toBe("cancelled");
        });

        it("leaves a replayed session alone when it is no longer open", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os2f"),
            bag(1),
          );
          const timeout = Object.assign(new Error("Request aborted"), {
            type: "StripeConnectionError",
          });
          stripe.create
            .mockRejectedValueOnce(timeout)
            .mockResolvedValueOnce(session(order, { status: "expired" }));

          await expect(checkout.openCheckoutSession(order)).rejects.toBe(
            timeout,
          );
          expect(stripe.create).toHaveBeenCalledTimes(2);
          expect(stripe.expire).not.toHaveBeenCalled();
          expect((await orderRow(order.id))!.status).toBe("cancelled");
        });

        it("still cancels the order when expiring the replayed session fails", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os2g"),
            bag(1),
          );
          const timeout = Object.assign(new Error("Request aborted"), {
            type: "StripeConnectionError",
          });
          const made = session(order);
          stripe.create
            .mockRejectedValueOnce(timeout)
            .mockResolvedValueOnce(made);
          stripe.expire.mockRejectedValue(new Error("expire failed"));

          // The shopper sees the original failure, not the clean up's.
          await expect(checkout.openCheckoutSession(order)).rejects.toBe(
            timeout,
          );
          expect(stripe.expire).toHaveBeenCalledWith(made.id);
          expect((await orderRow(order.id))!.status).toBe("cancelled");
        });

        it("expires a session that doesn't match the order and returns the stock", async () => {
          await db
            .update(schema.products)
            .set({ stockQuantity: 5 })
            .where(drizzle.eq(schema.products.slug, slug));
          const order = await checkout.reserveOrder(
            await makeUser("os3"),
            bag(2),
          );
          const created = session(order, {
            amount_total: order.totalCents - 1,
          });
          stripe.create.mockResolvedValue(created);
          stripe.expire.mockResolvedValue({ ...created, status: "expired" });
          await expect(checkout.openCheckoutSession(order)).rejects.toThrow(
            /did not match/,
          );
          expect(stripe.expire).toHaveBeenCalledWith(created.id);
          expect(await orderRow(order.id)).toMatchObject({
            status: "cancelled",
            stripeCheckoutSessionId: null,
          });
          expect(await stock()).toBe(5);
        });

        it("never hands out a session for an order closed meanwhile", async () => {
          const order = await checkout.reserveOrder(
            await makeUser("os4"),
            bag(1),
          );
          const created = session(order);
          // Another tab closes the order while Stripe is creating the session.
          stripe.create.mockImplementation(async () => {
            await checkout.releaseOrder(order.id, "cancelled");
            return created;
          });
          stripe.expire.mockResolvedValue({ ...created, status: "expired" });
          await expect(
            checkout.openCheckoutSession(order),
          ).rejects.toBeInstanceOf(checkout.CheckoutRefusal);
          expect(stripe.expire).toHaveBeenCalledWith(created.id);
          expect(
            (await orderRow(order.id))!.stripeCheckoutSessionId,
          ).toBeNull();
        });
      });
    });
  },
);
