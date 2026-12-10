// Product catalogue, backed by Postgres via Drizzle.
//
// The types below are the contract the UI renders against; the DB row shapes
// are mapped onto them in `toProduct` so pages and components stay unaware of
// the schema. Every exported query is cached with `use cache` because
// `cacheComponents` is on — an uncached await here would make the whole
// subtree dynamic on every request.

import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cacheLife, cacheTag } from "next/cache";
import { db } from "@/db";
import { categories, products } from "@/db/schema";
import { toContainsPattern } from "@/lib/like-pattern";
import { toStock, type Stock } from "@/lib/stock";

export { type Stock, type StockStatus, stockLabel, toStock } from "@/lib/stock";

export type Department = { label: string; href: string };

export type Category = {
  /** Fine-grained label, e.g. "Bags". */
  label: string;
  /** Top-level department the category hangs off, used for breadcrumbs. */
  department: Department;
};

/** A browsable collection: a department or one of its categories. */
export type CategoryCollection = {
  slug: string;
  label: string;
  /** Department above a leaf category; absent on a department itself. */
  parent?: Department;
  /**
   * Every leaf category in the department, so a leaf page can offer its
   * siblings. Empty for a department with no categories.
   */
  departmentCategories: Department[];
};

export type ProductImage = {
  src: string;
  alt: string;
  /** Intrinsic pixel size, so pages can reserve the right space. */
  width: number;
  height: number;
};

export type Product = {
  slug: string;
  name: string;
  price: number;
  category: Category;
  /** First image is the listing thumbnail; the rest are extra angles. */
  images: ProductImage[];
  description: string;
  details: string[];
  sizes?: string[];
  tag?: string;
  stock: Stock;
};

type CategoryRow = {
  slug: string;
  name: string;
  parent: { slug: string; name: string } | null;
};

type ProductRow = {
  slug: string;
  name: string;
  priceCents: number;
  description: string;
  details: string[];
  sizes: string[] | null;
  tag: string | null;
  stockQuantity: number;
  category: CategoryRow;
  images: {
    src: string;
    alt: string;
    width: number;
    height: number;
    position: number;
  }[];
};

function toProduct(row: ProductRow): Product {
  // A leaf category always has a department above it; fall back to the
  // category itself so a mis-seeded tree degrades instead of crashing.
  const department = row.category.parent ?? row.category;

  return {
    slug: row.slug,
    name: row.name,
    price: row.priceCents / 100,
    category: {
      label: row.category.name,
      department: { label: department.name, href: `/${department.slug}` },
    },
    images: row.images
      .slice()
      .sort((a, b) => a.position - b.position)
      .map(({ src, alt, width, height }) => ({ src, alt, width, height })),
    description: row.description,
    details: row.details,
    ...(row.sizes?.length ? { sizes: row.sizes } : {}),
    ...(row.tag ? { tag: row.tag } : {}),
    stock: toStock(row.stockQuantity),
  };
}

/** Columns and joins every product read needs. */
const productSelection = {
  columns: {
    slug: true,
    name: true,
    priceCents: true,
    description: true,
    details: true,
    sizes: true,
    tag: true,
    stockQuantity: true,
  },
  with: {
    category: {
      columns: { slug: true, name: true },
      with: { parent: { columns: { slug: true, name: true } } },
    },
    images: {
      columns: {
        src: true,
        alt: true,
        width: true,
        height: true,
        position: true,
      },
    },
  },
} as const;

export async function getProduct(slug: string): Promise<Product | undefined> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products", `product:${slug}`);

  const row = await db.query.products.findFirst({
    ...productSelection,
    where: eq(products.slug, slug),
  });

  return row ? toProduct(row) : undefined;
}

/** Products for the given slugs, returned in the order asked for. */
export async function getProductsBySlugs(slugs: string[]): Promise<Product[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products", ...slugs.map((slug) => `product:${slug}`));

  if (slugs.length === 0) return [];

  const rows = await db.query.products.findMany({
    ...productSelection,
    where: inArray(products.slug, slugs),
  });

  // `IN (...)` gives no ordering guarantee, so restore the curated order.
  const bySlug = new Map(rows.map((row) => [row.slug, row]));
  return slugs
    .map((slug) => bySlug.get(slug))
    .filter((row): row is (typeof rows)[number] => row !== undefined)
    .map(toProduct);
}

/**
 * Other products sharing a department, falling back to filling the row.
 * Takes plain strings rather than a `Product` because `use cache` serializes
 * its arguments into the cache key.
 */
export async function getRelatedProducts(
  slug: string,
  departmentHref: string,
  limit = 4,
): Promise<Product[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products", `product:${slug}`);

  const parents = alias(categories, "parents");
  const rows = await db
    .select({ slug: products.slug })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(parents, eq(categories.parentId, parents.id))
    .where(ne(products.slug, slug))
    .orderBy(
      sql`(coalesce('/' || ${parents.slug}, '') = ${departmentHref}) desc`,
      products.id,
    )
    .limit(limit);

  return getProductsBySlugs(rows.map((row) => row.slug));
}

/**
 * The most recently added products, newest first. `id` breaks ties so rows
 * inserted in the same instant still come back in a stable order.
 */
export async function getNewArrivals(limit = 24): Promise<Product[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products");

  const rows = await db.query.products.findMany({
    ...productSelection,
    orderBy: [desc(products.createdAt), desc(products.id)],
    limit,
  });

  return rows.map(toProduct);
}

/** A department or category by slug, with its parent and children. */
export async function getCategory(
  slug: string,
): Promise<CategoryCollection | undefined> {
  "use cache";
  cacheLife("minutes");
  cacheTag("categories", `category:${slug}`);

  const row = await db.query.categories.findFirst({
    columns: { slug: true, name: true },
    where: eq(categories.slug, slug),
    with: {
      parent: {
        columns: { slug: true, name: true },
        with: {
          children: {
            columns: { slug: true, name: true },
            orderBy: categories.id,
          },
        },
      },
      children: {
        columns: { slug: true, name: true },
        orderBy: categories.id,
      },
    },
  });
  if (!row) return undefined;

  const toLink = (category: { slug: string; name: string }): Department => ({
    label: category.name,
    href: `/${category.slug}`,
  });

  return {
    slug: row.slug,
    label: row.name,
    ...(row.parent ? { parent: toLink(row.parent) } : {}),
    departmentCategories: (row.parent?.children ?? row.children).map(toLink),
  };
}

/**
 * Products filed under a category, or under any child of a department,
 * newest first.
 */
export async function getCategoryProducts(slug: string): Promise<Product[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products", "categories", `category:${slug}`);

  const parents = alias(categories, "parents");
  const rows = await db
    .select({ slug: products.slug })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(parents, eq(categories.parentId, parents.id))
    .where(or(eq(categories.slug, slug), eq(parents.slug, slug)))
    .orderBy(desc(products.createdAt), desc(products.id));

  return getProductsBySlugs(rows.map((row) => row.slug));
}

/** Every category slug, departments included, for `generateStaticParams`. */
export async function getAllCategorySlugs(): Promise<string[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("categories");

  const rows = await db
    .select({ slug: categories.slug })
    .from(categories)
    .orderBy(categories.id);

  return rows.map((row) => row.slug);
}

/** Every slug, for `generateStaticParams`. */
export async function getAllProductSlugs(): Promise<string[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products");

  const rows = await db
    .select({ slug: products.slug })
    .from(products)
    .orderBy(products.id);

  return rows.map((row) => row.slug);
}

export const searchSorts = [
  { value: "relevance", label: "Relevance" },
  { value: "newest", label: "Newest" },
  { value: "price-asc", label: "Price, low to high" },
  { value: "price-desc", label: "Price, high to low" },
] as const;

export type SearchSort = (typeof searchSorts)[number]["value"];

export const isSearchSort = (value: unknown): value is SearchSort =>
  searchSorts.some((sort) => sort.value === value);

/** A department that has matches for the current query, with its count. */
export type SearchFacet = { slug: string; label: string; count: number };

export type SearchResults = {
  /** Matches, narrowed to `department` when one was asked for. */
  products: Product[];
  /** Every department with matches, counted before narrowing. */
  departments: SearchFacet[];
  /**
   * All matches (in `department` when one was asked for), which can exceed
   * `products.length`: only the first MAX_SEARCH_RESULTS are returned.
   */
  matchCount: number;
};

/** Longer queries are trimmed; each term is an extra `AND` clause. */
const MAX_SEARCH_TERMS = 6;
const MAX_SEARCH_RESULTS = 48;

/** Lower-cased, de-duplicated search terms. Exported so the page agrees. */
export const toSearchTerms = (query: string): string[] =>
  [
    ...new Set(
      query
        .toLowerCase()
        .split(/\s+/)
        .map((term) => term.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_SEARCH_TERMS);

/**
 * Products matching every term somewhere in their name, merchandising tag,
 * category, department, description or details.
 *
 * Relevance weights where a term landed — name beats category beats tag beats
 * copy — with newest first as the tie-break. Department counts are taken over
 * the whole match set so the facet list does not collapse once one is picked.
 */
export async function searchProducts(
  query: string,
  sort: SearchSort = "relevance",
  department?: string,
): Promise<SearchResults> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products", "categories");

  const terms = toSearchTerms(query);
  if (terms.length === 0)
    return { products: [], departments: [], matchCount: 0 };

  const parents = alias(categories, "parents");
  const detailsText = sql`array_to_string(${products.details}, ' ')`;

  const matches: SQL[] = [];
  const scores: SQL[] = [];
  for (const term of terms) {
    const pattern = toContainsPattern(term);
    const inName = ilike(products.name, pattern);
    const inCategory = or(
      ilike(categories.name, pattern),
      ilike(parents.name, pattern),
    )!;
    const inTag = ilike(products.tag, pattern);
    matches.push(
      or(
        inName,
        inCategory,
        inTag,
        ilike(products.description, pattern),
        sql`${detailsText} ilike ${pattern}`,
      )!,
    );
    scores.push(
      sql`case when ${inName} then 8 when ${inCategory} then 4 when ${inTag} then 2 else 1 end`,
    );
  }
  const score = sql<number>`(${sql.join(scores, sql` + `)})`;

  const ordering = {
    relevance: [desc(score), desc(products.createdAt)],
    newest: [desc(products.createdAt)],
    "price-asc": [asc(products.priceCents)],
    "price-desc": [desc(products.priceCents)],
  }[sort];

  // A leaf category's department is its parent; a product filed straight
  // under a department belongs to that department.
  const departmentSlug = sql<string>`coalesce(${parents.slug}, ${categories.slug})`;
  const departmentName = sql<string>`coalesce(${parents.name}, ${categories.name})`;

  // Facets count the whole match set, not just the page of results shown.
  const facetRows = await db
    .select({
      slug: departmentSlug,
      label: departmentName,
      count: sql<number>`count(*)::int`,
    })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(parents, eq(categories.parentId, parents.id))
    .where(and(...matches))
    .groupBy(departmentSlug, departmentName);
  const facets = facetRows.map((row) => ({ ...row, count: Number(row.count) }));

  const active = department
    ? facets.find((facet) => facet.slug === department)
    : undefined;
  const matchCount = active
    ? active.count
    : facets.reduce((sum, facet) => sum + facet.count, 0);
  if (matchCount === 0) return { products: [], departments: [], matchCount: 0 };

  const rows = await db
    .select({ slug: products.slug })
    .from(products)
    .innerJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(parents, eq(categories.parentId, parents.id))
    .where(
      and(
        ...matches,
        active ? sql`${departmentSlug} = ${active.slug}` : undefined,
      ),
    )
    .orderBy(...ordering, desc(products.id))
    .limit(MAX_SEARCH_RESULTS);

  return {
    products: await getProductsBySlugs(rows.map((row) => row.slug)),
    matchCount,
    departments: facets.sort((a, b) => a.label.localeCompare(b.label)),
  };
}

const wholeDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const withCents = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * "$1,650" for whole amounts (the house style), "$19.50" when there are
 * cents. Never rounds cents away, or a $19.50 unit price would read "$20"
 * beside a correct $39 line total.
 */
export const formatPrice = (price: number) =>
  (Number.isInteger(price) ? wholeDollars : withCents).format(price);

/** "1 piece", "12 pieces": the product count above a listing. */
export const pieceCount = (count: number) =>
  `${count} ${count === 1 ? "piece" : "pieces"}`;
