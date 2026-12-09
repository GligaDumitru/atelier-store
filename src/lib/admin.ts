// Database reads and writes for the admin area. Callers (admin pages and
// server actions) must have called `requireAdmin` first; nothing here checks
// the session.
//
// Nothing here is `use cache`d: admins must see current prices and stock, the
// same reason `getCartProducts` bypasses the catalogue cache. Inputs arrive
// already validated by `src/lib/admin-core.ts`; the rules that need the
// database (leaf category, unique slug, concurrent edits) are enforced here.

import "server-only";
import { and, asc, desc, eq, ilike, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { isUniqueViolation } from "@/db/errors";
import { categories, productImages, products } from "@/db/schema";
import { type Tx, withTransaction } from "@/db/tx";
import {
  type NewProductInput,
  type ProductImageInput,
  type ProductInput,
  toContainsPattern,
} from "@/lib/admin-core";
import { takePage } from "@/lib/orders-core";

export const ADMIN_PRODUCTS_PAGE_SIZE = 20;

export type AdminProductSummary = {
  id: number;
  slug: string;
  name: string;
  /** Display units, for `formatPrice`; components never divide cents. */
  price: number;
  stockQuantity: number;
  category: string;
  department: string | null;
  thumbnail: { src: string; alt: string } | null;
};

export type AdminProduct = {
  id: number;
  slug: string;
  name: string;
  priceCents: number;
  categoryId: number;
  description: string;
  details: string[];
  sizes: string[] | null;
  tag: string | null;
  stockQuantity: number;
  /**
   * `updated_at` to the millisecond, sent back with an edit so the write can
   * refuse if someone else saved in between.
   */
  version: string;
  image: ProductImageInput | null;
};

/** A category products can be filed under: a child of a department. */
export type CategoryOption = { id: number; name: string; department: string };

const parents = alias(categories, "parents");

/** Products matching `q` (name or slug), newest first, one page at a time. */
export async function listAdminProducts({
  q = "",
  page = 1,
  pageSize = ADMIN_PRODUCTS_PAGE_SIZE,
}: { q?: string; page?: number; pageSize?: number }) {
  const pattern = q ? toContainsPattern(q) : null;
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      name: products.name,
      priceCents: products.priceCents,
      stockQuantity: products.stockQuantity,
      category: categories.name,
      department: parents.name,
      thumbnailSrc: productImages.src,
      thumbnailAlt: productImages.alt,
    })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(parents, eq(categories.parentId, parents.id))
    .leftJoin(
      productImages,
      and(eq(productImages.productId, products.id), eq(productImages.position, 0)),
    )
    .where(pattern ? or(ilike(products.name, pattern), ilike(products.slug, pattern)) : undefined)
    .orderBy(desc(products.createdAt), desc(products.id))
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);

  const { items, hasMore } = takePage(rows, pageSize);
  return {
    products: items.map(
      ({ thumbnailSrc, thumbnailAlt, priceCents, ...row }): AdminProductSummary => ({
        ...row,
        price: priceCents / 100,
        thumbnail: thumbnailSrc ? { src: thumbnailSrc, alt: thumbnailAlt ?? "" } : null,
      }),
    ),
    page,
    hasMore,
  };
}

export async function getAdminProduct(id: number): Promise<AdminProduct | null> {
  const row = await db.query.products.findFirst({
    where: eq(products.id, id),
    columns: {
      id: true,
      slug: true,
      name: true,
      priceCents: true,
      categoryId: true,
      description: true,
      details: true,
      sizes: true,
      tag: true,
      stockQuantity: true,
      updatedAt: true,
    },
    with: {
      images: {
        columns: { src: true, alt: true, width: true, height: true },
        where: eq(productImages.position, 0),
        limit: 1,
      },
    },
  });
  if (!row) return null;

  const { updatedAt, images, ...product } = row;
  return { ...product, version: updatedAt.toISOString(), image: images[0] ?? null };
}

/** Every category a product can be filed under, grouped by department. */
export async function listCategoryOptions(): Promise<CategoryOption[]> {
  return db
    .select({ id: categories.id, name: categories.name, department: parents.name })
    .from(categories)
    .innerJoin(parents, eq(categories.parentId, parents.id))
    .orderBy(asc(parents.id), asc(categories.id));
}

export type WriteResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; reason: "slug-taken" | "category" | "not-found" | "stale" };

/** Whether `categoryId` is a leaf category (has a department above it). */
async function isLeafCategory(tx: Tx, categoryId: number): Promise<boolean> {
  const [row] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), isNotNull(categories.parentId)));
  return row !== undefined;
}

const productColumns = (input: ProductInput) => ({
  name: input.name,
  priceCents: input.priceCents,
  categoryId: input.categoryId,
  description: input.description,
  details: input.details,
  sizes: input.sizes,
  tag: input.tag,
});

/** The listing image (position 0), inserted or replaced. */
const saveImage = (tx: Tx, productId: number, image: ProductImageInput) =>
  tx
    .insert(productImages)
    .values({ productId, position: 0, ...image })
    .onConflictDoUpdate({
      target: [productImages.productId, productImages.position],
      set: image,
    });

/** Creates a product with no stock; stock is set separately. */
export async function createProduct(
  input: NewProductInput,
): Promise<WriteResult<{ id: number; slug: string }>> {
  try {
    return await withTransaction(async (tx) => {
      if (!(await isLeafCategory(tx, input.categoryId))) {
        return { ok: false, reason: "category" } as const;
      }
      const [created] = await tx
        .insert(products)
        .values({ slug: input.slug, ...productColumns(input), stockQuantity: 0 })
        .returning({ id: products.id, slug: products.slug });
      await saveImage(tx, created.id, input.image);
      return { ok: true, ...created } as const;
    });
  } catch (error) {
    if (isUniqueViolation(error, "products_slug_unique")) {
      return { ok: false, reason: "slug-taken" };
    }
    throw error;
  }
}

/**
 * Saves an edit made against `version`. Refuses ("stale") if the product was
 * saved since, so two admins can't silently overwrite each other. Stock and
 * slug are never touched here.
 */
export async function updateProduct(
  id: number,
  version: string,
  input: ProductInput,
): Promise<WriteResult<{ slug: string; version: string }>> {
  return withTransaction(async (tx) => {
    if (!(await isLeafCategory(tx, input.categoryId))) {
      return { ok: false, reason: "category" } as const;
    }
    const [updated] = await tx
      .update(products)
      .set({ ...productColumns(input), updatedAt: sql`now()` })
      .where(
        and(
          eq(products.id, id),
          sql`date_trunc('milliseconds', ${products.updatedAt}) = ${version}::timestamptz`,
        ),
      )
      .returning({ slug: products.slug, updatedAt: products.updatedAt });
    if (!updated) {
      const [exists] = await tx.select({ id: products.id }).from(products).where(eq(products.id, id));
      return { ok: false, reason: exists ? "stale" : "not-found" } as const;
    }
    await saveImage(tx, id, input.image);
    return { ok: true, slug: updated.slug, version: updated.updatedAt.toISOString() } as const;
  });
}

export type StockResult =
  | { ok: true; slug: string; quantity: number }
  | { ok: false; reason: "stale"; current: number }
  | { ok: false; reason: "not-found" };

/**
 * Sets stock only if it still equals `expected`, the quantity the admin was
 * looking at. Checkout reserves stock concurrently (`stock - n`), so a blind
 * "set to 40" could undo a reservation; this refuses and reports the current
 * quantity instead.
 */
export async function setStock(
  id: number,
  quantity: number,
  expected: number,
): Promise<StockResult> {
  const [updated] = await db
    .update(products)
    .set({ stockQuantity: quantity })
    .where(and(eq(products.id, id), eq(products.stockQuantity, expected)))
    .returning({ slug: products.slug, quantity: products.stockQuantity });
  if (updated) return { ok: true, ...updated };

  const [current] = await db
    .select({ quantity: products.stockQuantity })
    .from(products)
    .where(eq(products.id, id));
  return current
    ? { ok: false, reason: "stale", current: current.quantity }
    : { ok: false, reason: "not-found" };
}
