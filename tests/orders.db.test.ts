// Order history reads against a real database: ownership scoping, ordering,
// pagination and item counts. Opt-in because it writes rows:
//
//   RUN_DB_TESTS=1 npm run test
//
// Point DATABASE_URL at a dev or Neon branch database, never production.
// Everything it creates (two users and their orders) is deleted afterwards.

import { randomBytes, randomUUID } from "node:crypto";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const enabled = process.env.RUN_DB_TESTS === "1";
const runId = randomBytes(4).toString("hex");

let orders: typeof import("@/lib/orders");
let db: typeof import("@/db").db;
let schema: typeof import("@/db/schema");
let drizzle: typeof import("drizzle-orm");

const userIds: string[] = [];

async function makeUser(label: string) {
  const id = randomUUID();
  await db.insert(schema.user).values({
    id,
    name: label,
    email: `orders-test+${runId}-${label}@example.test`,
  });
  userIds.push(id);
  return id;
}

/** Inserts a finished (cancelled) order directly; no stock is touched. */
async function makeOrder(
  userId: string,
  createdAt: Date,
  lines: {
    slug: string;
    quantity: number;
    unitPriceCents: number;
    productId?: number;
  }[],
) {
  const id = randomUUID();
  const subtotal = lines.reduce(
    (sum, line) => sum + line.quantity * line.unitPriceCents,
    0,
  );
  await db.insert(schema.orders).values({
    id,
    userId,
    status: "cancelled",
    subtotalCents: subtotal,
    totalCents: subtotal,
    email: `orders-test+${runId}@example.test`,
    expiresAt: createdAt,
    stockReleasedAt: createdAt,
    createdAt,
  });
  if (lines.length > 0) {
    await db.insert(schema.orderItems).values(
      lines.map((line) => ({
        orderId: id,
        productId: line.productId ?? null,
        slug: line.slug,
        name: line.slug,
        unitPriceCents: line.unitPriceCents,
        quantity: line.quantity,
        lineTotalCents: line.quantity * line.unitPriceCents,
      })),
    );
  }
  return id;
}

describe.skipIf(!enabled)(
  "order history against the database",
  { timeout: 30_000 },
  () => {
    let alice: string;
    let bob: string;
    const aliceOrders: string[] = [];
    let bobOrder: string;

    beforeAll(async () => {
      drizzle = await import("drizzle-orm");
      ({ db } = await import("@/db"));
      schema = await import("@/db/schema");
      orders = await import("@/lib/orders");

      alice = await makeUser("alice");
      bob = await makeUser("bob");

      // Oldest first; the last one is the newest.
      const base = Date.now() - 10 * 60 * 1000;
      for (let index = 0; index < 3; index++) {
        aliceOrders.push(
          await makeOrder(alice, new Date(base + index * 1000), [
            { slug: "a", quantity: index + 1, unitPriceCents: 1000 },
            { slug: "b", quantity: 2, unitPriceCents: 250 },
          ]),
        );
      }
      bobOrder = await makeOrder(bob, new Date(base + 5000), [
        { slug: "a", quantity: 1, unitPriceCents: 1000 },
      ]);
    });

    afterAll(async () => {
      if (!db || userIds.length === 0) return;
      await db
        .delete(schema.orders)
        .where(drizzle.inArray(schema.orders.userId, userIds));
      await db
        .delete(schema.user)
        .where(drizzle.inArray(schema.user.id, userIds));
    });

    it("lists only the owner's orders, newest first, with totals and item counts", async () => {
      const result = await orders.listOrdersForUser(alice, { pageSize: 10 });

      expect(result.hasMore).toBe(false);
      expect(result.orders.map((order) => order.id)).toEqual(
        [...aliceOrders].reverse(),
      );
      expect(result.orders.map((order) => order.id)).not.toContain(bobOrder);
      expect(result.orders[0]).toMatchObject({
        status: "cancelled",
        total: 35,
        itemCount: 5,
      });
      expect(result.orders[2]).toMatchObject({ total: 15, itemCount: 3 });
    });

    it("pages without overlap or gaps", async () => {
      const first = await orders.listOrdersForUser(alice, {
        page: 1,
        pageSize: 2,
      });
      const second = await orders.listOrdersForUser(alice, {
        page: 2,
        pageSize: 2,
      });
      const third = await orders.listOrdersForUser(alice, {
        page: 3,
        pageSize: 2,
      });

      expect(first.hasMore).toBe(true);
      expect(second.hasMore).toBe(false);
      expect(third.orders).toEqual([]);
      expect(
        [...first.orders, ...second.orders].map((order) => order.id),
      ).toEqual([...aliceOrders].reverse());
    });

    it("links lines to the product as it is now, with its listing image", async () => {
      const product = await db.query.products.findFirst({
        columns: { id: true, slug: true },
        with: {
          images: {
            columns: { src: true },
            where: drizzle.eq(schema.productImages.position, 0),
          },
        },
        where: drizzle.like(schema.products.slug, "%"),
      });
      if (!product || product.images.length === 0)
        throw new Error("Seed the catalogue first (npm run db:seed)");

      const id = await makeOrder(alice, new Date(Date.now() - 60 * 60 * 1000), [
        // Snapshot slug differs on purpose: links use the product's current slug.
        {
          slug: "old-slug",
          quantity: 2,
          unitPriceCents: 500,
          productId: product.id,
        },
      ]);
      const own = await orders.getOrderForUser(alice, id);
      expect(own!.lines).toMatchObject([
        {
          slug: "old-slug",
          productSlug: product.slug,
          image: { src: product.images[0].src },
          quantity: 2,
          unitPrice: 5,
          lineTotal: 10,
        },
      ]);
      expect(own).toMatchObject({
        subtotal: 10,
        shipping: 0,
        total: 10,
        status: "cancelled",
      });
    });

    it("returns an empty history for a customer with no orders", async () => {
      const carol = await makeUser("carol");
      expect(await orders.listOrdersForUser(carol, { pageSize: 10 })).toEqual({
        orders: [],
        page: 1,
        hasMore: false,
      });
    });

    it("never returns another customer's order details", async () => {
      expect(await orders.getOrderForUser(bob, aliceOrders[0])).toBeNull();
      expect(await orders.getOrderForUser(alice, bobOrder)).toBeNull();

      const own = await orders.getOrderForUser(alice, aliceOrders[0]);
      expect(own).toMatchObject({
        id: aliceOrders[0],
        total: 15,
        paidAt: null,
        shippingAddress: null,
      });
      expect(own!.lines.map((line) => line.slug)).toEqual(["a", "b"]);
      // Snapshot lines without a product row: no link, no image.
      expect(own!.lines[0]).toMatchObject({
        productSlug: null,
        image: null,
        quantity: 1,
        unitPrice: 10,
        lineTotal: 10,
      });
    });
  },
);
