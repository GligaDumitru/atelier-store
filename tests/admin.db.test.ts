// Admin product writes against a real database: leaf-category rule, unique
// slugs, the edit version check and compare-and-set stock. Opt-in because it
// writes rows:
//
//   RUN_DB_TESTS=1 npm run test
//
// Point DATABASE_URL at a dev or Neon branch database, never production.
// Everything it creates (a department, a category and products under them)
// is deleted afterwards.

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

describe.skipIf(!enabled)("admin product writes against the database", { timeout: 30_000 }, () => {
  let departmentId: number;
  let categoryId: number;

  const input = (slug: string, overrides: Partial<NewProductInput> = {}): NewProductInput => ({
    slug: `${prefix}-${slug}`,
    name: `Test ${slug}`,
    priceCents: 12000,
    categoryId,
    description: "Test product.",
    details: ["One"],
    sizes: ["S", "M"],
    tag: null,
    image: { src: "https://images.unsplash.com/photo-1", alt: "Test", width: 1400, height: 1754 },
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
    [{ id: categoryId }] = await db
      .insert(schema.categories)
      .values({ slug: `${prefix}-cat`, name: "Test category", parentId: departmentId })
      .returning({ id: schema.categories.id });
  });

  afterAll(async () => {
    if (!db) return;
    // Images cascade with their product.
    await db
      .delete(schema.products)
      .where(drizzle.like(schema.products.slug, `${prefix}-%`));
    await db
      .delete(schema.categories)
      .where(drizzle.inArray(schema.categories.id, [categoryId, departmentId].filter(Boolean)));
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
      image: { src: "https://images.unsplash.com/photo-1", width: 1400, height: 1754 },
    });
  });

  it("refuses a slug that is already used", async () => {
    expect((await admin.createProduct(input("dupe"))).ok).toBe(true);
    expect(await admin.createProduct(input("dupe"))).toEqual({ ok: false, reason: "slug-taken" });
  });

  it("refuses to file a product under a department", async () => {
    expect(await admin.createProduct(input("dept", { categoryId: departmentId }))).toEqual({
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
      image: { src: "https://images.unsplash.com/photo-2", alt: "New", width: 800, height: 1000 },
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
      await admin.updateProduct(created.id, before.version, { ...input("edit"), name: "Lost" }),
    ).toEqual({ ok: false, reason: "stale" });
    expect((await admin.getAdminProduct(created.id))?.name).toBe("Renamed");

    expect(await admin.updateProduct(999_999_999, before.version, input("edit"))).toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("sets stock only while it still equals the expected quantity", async () => {
    const created = await admin.createProduct(input("stock"));
    if (!created.ok) throw new Error("create failed");

    expect(await admin.setStock(created.id, 10, 0)).toMatchObject({ ok: true, quantity: 10 });

    // A checkout takes 3 while the admin's form still says 10.
    await db
      .update(schema.products)
      .set({ stockQuantity: drizzle.sql`${schema.products.stockQuantity} - 3` })
      .where(drizzle.eq(schema.products.id, created.id));

    expect(await admin.setStock(created.id, 40, 10)).toEqual({
      ok: false,
      reason: "stale",
      current: 7,
    });
    expect((await admin.getAdminProduct(created.id))?.stockQuantity).toBe(7);
    expect(await admin.setStock(created.id, 40, 7)).toMatchObject({ ok: true, quantity: 40 });
    expect(await admin.setStock(999_999_999, 1, 0)).toEqual({ ok: false, reason: "not-found" });
  });

  it("lists and searches products, newest first, with display prices", async () => {
    const { products } = await admin.listAdminProducts({ q: prefix, pageSize: 50 });
    expect(products.length).toBeGreaterThanOrEqual(4);
    expect(products.every((product) => product.slug.startsWith(prefix))).toBe(true);
    expect(products[0]).toMatchObject({ category: "Test category", department: "Test department" });
    expect(products.find((product) => product.slug === `${prefix}-create`)?.price).toBe(120);

    const paged = await admin.listAdminProducts({ q: prefix, pageSize: 2 });
    expect(paged.products).toHaveLength(2);
    expect(paged.hasMore).toBe(true);
  });

  it("offers only leaf categories", async () => {
    const options = await admin.listCategoryOptions();
    expect(options).toContainEqual({ id: categoryId, name: "Test category", department: "Test department" });
    expect(options.some((option) => option.id === departmentId)).toBe(false);
  });
});
