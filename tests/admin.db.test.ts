// Admin product and stock writes against a real database: leaf-category rule,
// unique slugs, the edit version check, set/adjust stock with its movement log,
// the stock floor, a checkout racing an admin change, and the stock overview.
// Opt-in because it writes rows:
//
//   RUN_DB_TESTS=1 npm run test
//
// Point DATABASE_URL at a dev or Neon branch database, never production.
// Everything it creates (two users, a department, a category, products under
// them, an order and stock movements) is deleted afterwards.

import { randomBytes } from "node:crypto";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { NewProductInput } from "@/lib/admin-core";

config({ path: ".env.local", quiet: true });
config({ quiet: true });

const enabled = process.env.RUN_DB_TESTS === "1";
const runId = randomBytes(4).toString("hex");
const prefix = `admin-test-${runId}`;

let admin: typeof import("@/lib/admin");
let db: typeof import("@/db").db;
let schema: typeof import("@/db/schema");
let drizzle: typeof import("drizzle-orm");

describe.skipIf(!enabled)(
  "admin product writes against the database",
  { timeout: 30_000 },
  () => {
    let departmentId: number;
    let categoryId: number;
    let adminUserId: string;
    let shopper: {
      id: string;
      name: string;
      email: string;
      role: "customer";
      createdAt: Date;
    };

    const input = (
      slug: string,
      overrides: Partial<NewProductInput> = {},
    ): NewProductInput => ({
      slug: `${prefix}-${slug}`,
      name: `Test ${slug}`,
      priceCents: 12000,
      categoryId,
      description: "Test product.",
      details: ["One"],
      sizes: ["S", "M"],
      tag: null,
      image: {
        src: "https://images.unsplash.com/photo-1",
        alt: "Test",
        width: 1400,
        height: 1754,
      },
      ...overrides,
    });

    beforeAll(async () => {
      drizzle = await import("drizzle-orm");
      ({ db } = await import("@/db"));
      schema = await import("@/db/schema");
      admin = await import("@/lib/admin");

      [{ id: departmentId }] = await db
        .insert(schema.categories)
        .values({ slug: `${prefix}-dept`, name: "Test department" })
        .returning({ id: schema.categories.id });
      adminUserId = crypto.randomUUID();
      await db.insert(schema.user).values({
        id: adminUserId,
        name: "Admin",
        email: `${prefix}-admin@example.test`,
        role: "admin",
      });
      shopper = {
        id: crypto.randomUUID(),
        name: "Shopper",
        email: `${prefix}-shopper@example.test`,
        role: "customer",
        createdAt: new Date(),
      };
      await db
        .insert(schema.user)
        .values({ id: shopper.id, name: shopper.name, email: shopper.email });

      [{ id: categoryId }] = await db
        .insert(schema.categories)
        .values({
          slug: `${prefix}-cat`,
          name: "Test category",
          parentId: departmentId,
        })
        .returning({ id: schema.categories.id });
    });

    afterAll(async () => {
      if (!db) return;
      const testProducts = await db
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(drizzle.like(schema.products.slug, `${prefix}-%`));
      const productIds = testProducts.map((row) => row.id);
      if (productIds.length > 0) {
        await db
          .delete(schema.stockMovements)
          .where(drizzle.inArray(schema.stockMovements.productId, productIds));
      }
      const userIds = [adminUserId, shopper?.id].filter(Boolean);
      if (userIds.length > 0) {
        await db
          .delete(schema.orders)
          .where(drizzle.inArray(schema.orders.userId, userIds));
        await db
          .delete(schema.user)
          .where(drizzle.inArray(schema.user.id, userIds));
      }
      // Images cascade with their product.
      await db
        .delete(schema.products)
        .where(drizzle.like(schema.products.slug, `${prefix}-%`));
      await db
        .delete(schema.categories)
        .where(
          drizzle.inArray(
            schema.categories.id,
            [categoryId, departmentId].filter(Boolean),
          ),
        );
    });

    it("creates a product with no stock and its listing image", async () => {
      const result = await admin.createProduct(input("create"));
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const product = await admin.getAdminProduct(result.id);
      expect(product).toMatchObject({
        slug: `${prefix}-create`,
        priceCents: 12000,
        categoryId,
        sizes: ["S", "M"],
        stockQuantity: 0,
        image: {
          src: "https://images.unsplash.com/photo-1",
          width: 1400,
          height: 1754,
        },
      });
    });

    it("refuses a slug that is already used", async () => {
      expect((await admin.createProduct(input("dupe"))).ok).toBe(true);
      expect(await admin.createProduct(input("dupe"))).toEqual({
        ok: false,
        reason: "slug-taken",
      });
    });

    it("refuses to file a product under a department", async () => {
      expect(
        await admin.createProduct(input("dept", { categoryId: departmentId })),
      ).toEqual({
        ok: false,
        reason: "category",
      });
      const [row] = await db
        .select({ id: schema.products.id })
        .from(schema.products)
        .where(drizzle.eq(schema.products.slug, `${prefix}-dept`));
      expect(row).toBeUndefined();
    });

    it("saves an edit made against the current version, then refuses the stale one", async () => {
      const created = await admin.createProduct(input("edit"));
      if (!created.ok) throw new Error("create failed");
      const before = await admin.getAdminProduct(created.id);
      if (!before) throw new Error("missing");

      const first = await admin.updateProduct(created.id, before.version, {
        ...input("edit"),
        name: "Renamed",
        priceCents: 9950,
        sizes: null,
        image: {
          src: "https://images.unsplash.com/photo-2",
          alt: "New",
          width: 800,
          height: 1000,
        },
      });
      expect(first).toMatchObject({ ok: true, slug: `${prefix}-edit` });

      const after = await admin.getAdminProduct(created.id);
      expect(after).toMatchObject({
        name: "Renamed",
        priceCents: 9950,
        sizes: null,
        image: { src: "https://images.unsplash.com/photo-2", width: 800 },
      });
      expect(after?.version).not.toBe(before.version);

      // A second admin still holding the old version is refused.
      expect(
        await admin.updateProduct(created.id, before.version, {
          ...input("edit"),
          name: "Lost",
        }),
      ).toEqual({ ok: false, reason: "stale" });
      expect((await admin.getAdminProduct(created.id))?.name).toBe("Renamed");

      expect(
        await admin.updateProduct(999_999_999, before.version, input("edit")),
      ).toEqual({
        ok: false,
        reason: "not-found",
      });
    });

    /** A product of our own with `stock` units, and its id. */
    async function stocked(label: string, stock: number) {
      const created = await admin.createProduct(input(label));
      if (!created.ok) throw new Error("create failed");
      if (stock > 0) {
        await db
          .update(schema.products)
          .set({ stockQuantity: stock })
          .where(drizzle.eq(schema.products.id, created.id));
      }
      return created.id;
    }

    const movesFor = (productId: number) =>
      db
        .select({
          delta: schema.stockMovements.delta,
          quantityAfter: schema.stockMovements.quantityAfter,
          reason: schema.stockMovements.reason,
          actorUserId: schema.stockMovements.actorUserId,
          note: schema.stockMovements.note,
          orderId: schema.stockMovements.orderId,
        })
        .from(schema.stockMovements)
        .where(drizzle.eq(schema.stockMovements.productId, productId))
        .orderBy(schema.stockMovements.id);

    const onHand = async (productId: number) =>
      (await admin.getAdminProduct(productId))!.stockQuantity;

    it("sets stock only while it still equals the expected quantity, and logs it", async () => {
      const id = await stocked("set", 0);
      const actor = { userId: adminUserId, note: "Count" };

      expect(
        await admin.changeStock(
          id,
          { mode: "set", quantity: 10, expected: 0 },
          actor,
        ),
      ).toMatchObject({
        ok: true,
        quantity: 10,
      });

      // A checkout takes 3 while the admin's form still says 10.
      await db
        .update(schema.products)
        .set({
          stockQuantity: drizzle.sql`${schema.products.stockQuantity} - 3`,
        })
        .where(drizzle.eq(schema.products.id, id));

      expect(
        await admin.changeStock(
          id,
          { mode: "set", quantity: 40, expected: 10 },
          actor,
        ),
      ).toEqual({
        ok: false,
        reason: "stale",
        current: 7,
      });
      expect(await onHand(id)).toBe(7);

      // Setting the number it already is logs nothing.
      expect(
        await admin.changeStock(
          id,
          { mode: "set", quantity: 7, expected: 7 },
          actor,
        ),
      ).toMatchObject({
        ok: true,
        changed: false,
      });

      // `changeStock` bounds "set" itself, not only through the form parser.
      for (const quantity of [-1, 100_001, 1.5]) {
        expect(
          await admin.changeStock(
            id,
            { mode: "set", quantity, expected: 7 },
            actor,
          ),
        ).toEqual({
          ok: false,
          reason: "out-of-range",
          current: 7,
        });
      }
      expect(await movesFor(id)).toEqual([
        {
          delta: 10,
          quantityAfter: 10,
          reason: "admin_set",
          actorUserId: adminUserId,
          note: "Count",
          orderId: null,
        },
      ]);

      expect(
        await admin.changeStock(
          999_999_999,
          { mode: "set", quantity: 1, expected: 0 },
          actor,
        ),
      ).toEqual({
        ok: false,
        reason: "not-found",
      });
    });

    it("adjusts relative to current stock within 0..100000, and logs it", async () => {
      const id = await stocked("adjust", 5);
      const actor = { userId: adminUserId, note: null };

      expect(
        await admin.changeStock(id, { mode: "adjust", delta: 10 }, actor),
      ).toMatchObject({ quantity: 15 });
      expect(
        await admin.changeStock(id, { mode: "adjust", delta: -16 }, actor),
      ).toEqual({
        ok: false,
        reason: "out-of-range",
        current: 15,
      });
      expect(
        await admin.changeStock(id, { mode: "adjust", delta: 100_000 }, actor),
      ).toMatchObject({
        reason: "out-of-range",
      });
      expect(
        await admin.changeStock(id, { mode: "adjust", delta: -15 }, actor),
      ).toMatchObject({ quantity: 0 });
      expect(
        (await movesFor(id)).map((move) => [
          move.delta,
          move.quantityAfter,
          move.reason,
        ]),
      ).toEqual([
        [10, 15, "admin_adjust"],
        [-15, 0, "admin_adjust"],
      ]);
    });

    it("still lets an admin remove units when a release left stock above 100000", async () => {
      const id = await stocked("over-cap", 100_005);
      const actor = { userId: adminUserId, note: null };
      expect(
        await admin.changeStock(id, { mode: "adjust", delta: 1 }, actor),
      ).toMatchObject({
        reason: "out-of-range",
      });
      expect(
        await admin.changeStock(id, { mode: "adjust", delta: -1 }, actor),
      ).toMatchObject({
        ok: true,
        quantity: 100_004,
      });
    });

    it("refuses negative stock in the database itself", async () => {
      const id = await stocked("floor", 1);
      await expect(
        db
          .update(schema.products)
          .set({ stockQuantity: -1 })
          .where(drizzle.eq(schema.products.id, id)),
      ).rejects.toThrow();
      expect(await onHand(id)).toBe(1);
    });

    it("keeps stock and its log consistent when a checkout races an admin change", async () => {
      const checkout = await import("@/lib/checkout");
      const id = await stocked("race", 5);
      const product = (await admin.getAdminProduct(id))!;
      const versionBefore = product.version;
      const bag = { lines: [{ slug: product.slug, size: "S", quantity: 2 }] };

      for (const change of [
        { mode: "set", quantity: 10, expected: 5 } as const,
        { mode: "adjust", delta: 4 } as const,
      ]) {
        const results = await Promise.allSettled([
          checkout.reserveOrder(shopper, bag),
          admin.changeStock(id, change, { userId: adminUserId, note: null }),
        ]);
        expect(results[0].status).toBe("fulfilled");
        const order = (results[0] as PromiseFulfilledResult<{ id: string }>)
          .value;
        await checkout.releaseOrder(order.id, "cancelled");
      }

      // Whatever order things ran in, the log replays to the stored number:
      // each row starts where the previous one ended.
      const moves = await movesFor(id);
      let running = 5;
      for (const move of moves) {
        running += move.delta;
        expect(move.quantityAfter).toBe(running);
      }
      expect(await onHand(id)).toBe(running);
      expect(moves.filter((move) => move.reason === "reserve")).toHaveLength(2);
      expect(moves.filter((move) => move.reason === "release")).toHaveLength(2);

      // Checkouts no longer touch updated_at, so an open details edit isn't stale.
      expect((await admin.getAdminProduct(id))!.version).toBe(versionBefore);
    });

    it("lists stock lowest first with what open checkouts hold, unpaid ones past expiry flagged", async () => {
      const soldOut = await stocked("list-zero", 0);
      const low = await stocked("list-low", 3);
      const plenty = await stocked("list-plenty", 50);

      // Two open checkouts past their expiry: an unpaid one holding 3 of `low`
      // (overdue), and a completed one awaiting payment holding 2 of `plenty`
      // (reserved, but not overdue: no expiry is coming for it).
      const pendingId = crypto.randomUUID();
      await db.insert(schema.orders).values({
        id: pendingId,
        userId: adminUserId,
        status: "pending",
        subtotalCents: 3000,
        totalCents: 3000,
        email: `${prefix}-admin@example.test`,
        expiresAt: new Date(Date.now() - 60_000),
      });
      await db.insert(schema.orderItems).values({
        orderId: pendingId,
        productId: low,
        slug: `${prefix}-list-low`,
        name: "x",
        size: null,
        unitPriceCents: 1000,
        quantity: 3,
        lineTotalCents: 3000,
      });
      const orderId = crypto.randomUUID();
      await db.insert(schema.orders).values({
        id: orderId,
        userId: shopper.id,
        status: "processing",
        subtotalCents: 2000,
        totalCents: 2000,
        email: shopper.email,
        expiresAt: new Date(Date.now() - 60_000),
      });
      await db.insert(schema.orderItems).values({
        orderId,
        productId: plenty,
        slug: `${prefix}-list-plenty`,
        name: "x",
        size: null,
        unitPriceCents: 1000,
        quantity: 2,
        lineTotalCents: 2000,
      });

      const all = await admin.listStock({ q: `${prefix}-list`, pageSize: 50 });
      expect(all.rows.map((row) => row.id)).toEqual([soldOut, low, plenty]);
      expect(all.rows[1]).toMatchObject({
        onHand: 3,
        reserved: 3,
        reservedOverdue: 3,
      });
      expect(all.rows[2]).toMatchObject({
        onHand: 50,
        reserved: 2,
        reservedOverdue: 0,
      });
      expect(all.rows[0]).toMatchObject({ reserved: 0, reservedOverdue: 0 });

      const only = async (filter: "sold-out" | "low" | "in-stock") =>
        (await admin.listStock({ q: `${prefix}-list`, filter })).rows.map(
          (row) => row.id,
        );
      expect(await only("sold-out")).toEqual([soldOut]);
      expect(await only("low")).toEqual([low]);
      expect(await only("in-stock")).toEqual([plenty]);
    });

    it("shows a product's stock history with the admin's email", async () => {
      const id = await stocked("history", 0);
      await admin.changeStock(
        id,
        { mode: "adjust", delta: 6 },
        { userId: adminUserId, note: "Delivery" },
      );
      expect(await admin.listStockMovements(id)).toMatchObject([
        {
          delta: 6,
          quantityAfter: 6,
          reason: "admin_adjust",
          note: "Delivery",
          actorEmail: `${prefix}-admin@example.test`,
        },
      ]);
    });

    it("orders history by when each change took the row lock, not by transaction start", async () => {
      const id = await stocked("history-order", 0);
      // A release whose transaction started first but locked the row second
      // gets the later id and the earlier created_at.
      const now = Date.now();
      await db.insert(schema.stockMovements).values([
        {
          productId: id,
          delta: 5,
          quantityAfter: 5,
          reason: "admin_adjust",
          createdAt: new Date(now),
        },
        {
          productId: id,
          delta: 2,
          quantityAfter: 7,
          reason: "release",
          createdAt: new Date(now - 1000),
        },
      ]);
      expect(
        (await admin.listStockMovements(id)).map((move) => move.quantityAfter),
      ).toEqual([7, 5]);
    });

    it("lists and searches products, newest first, with display prices", async () => {
      const { products } = await admin.listAdminProducts({
        q: prefix,
        pageSize: 50,
      });
      expect(products.length).toBeGreaterThanOrEqual(4);
      expect(products.every((product) => product.slug.startsWith(prefix))).toBe(
        true,
      );
      expect(products[0]).toMatchObject({
        category: "Test category",
        department: "Test department",
      });
      expect(
        products.find((product) => product.slug === `${prefix}-create`)?.price,
      ).toBe(120);

      const paged = await admin.listAdminProducts({ q: prefix, pageSize: 2 });
      expect(paged.products).toHaveLength(2);
      expect(paged.hasMore).toBe(true);
    });

    it("offers only leaf categories", async () => {
      const options = await admin.listCategoryOptions();
      expect(options).toContainEqual({
        id: categoryId,
        name: "Test category",
        department: "Test department",
      });
      expect(options.some((option) => option.id === departmentId)).toBe(false);
    });
  },
);
