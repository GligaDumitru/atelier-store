// Pure validation for the admin forms, unit-tested in tests/admin-core.test.ts.
// Server actions run every submitted field through these before anything
// touches the database: form data is untrusted even from an admin's browser.

import { MAX_SIZE_LENGTH, MAX_SLUG_LENGTH } from "@/lib/cart-core";

export const PRODUCT_LIMITS = {
  name: 120,
  slug: Math.min(80, MAX_SLUG_LENGTH),
  description: 2000,
  details: 12,
  detail: 200,
  sizes: 12,
  size: Math.min(12, MAX_SIZE_LENGTH),
  tag: 24,
  alt: 200,
  imageDimension: 10000,
  /** Stripe's largest amount for a USD charge: $999,999.99. */
  priceCents: 99_999_999,
  stock: 100_000,
  stockNote: 200,
  query: 80,
} as const;

/** Lower-case words joined by single hyphens, e.g. "woven-leather-tote". */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Where product images may live; matches `images.remotePatterns` in next.config.ts. */
const IMAGE_HOST = "images.unsplash.com";

export const productFields = [
  "name",
  "slug",
  "price",
  "categoryId",
  "description",
  "details",
  "sizes",
  "tag",
  "imageSrc",
  "imageAlt",
  "imageWidth",
  "imageHeight",
] as const;
export type ProductField = (typeof productFields)[number];
export type FieldErrors<F extends string> = Partial<Record<F, string>>;
export type Parsed<T, F extends string> =
  { ok: true; value: T } | { ok: false; errors: FieldErrors<F> };

export type ProductImageInput = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

/** Everything an admin can edit. The slug is fixed once a product exists. */
export type ProductInput = {
  name: string;
  priceCents: number;
  categoryId: number;
  description: string;
  details: string[];
  sizes: string[] | null;
  tag: string | null;
  image: ProductImageInput;
};
export type NewProductInput = ProductInput & { slug: string };

/** A string field, or "" when missing or not a string (e.g. a file). */
const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

/**
 * The submitted values, trimmed to a sane length, so a form that failed
 * validation can show what was typed.
 */
export function formValues<F extends string>(
  formData: FormData,
  fields: readonly F[],
) {
  return Object.fromEntries(
    fields.map((field) => [field, text(formData, field).slice(0, 5000)]),
  ) as Record<F, string>;
}

/**
 * Dollars as typed ("1650", "1,650.5", "$12.99") to integer cents, using
 * string arithmetic so no float ever touches money. `null` if malformed.
 */
export function dollarsToCents(input: string): number | null {
  let value = input.trim().replace(/^\$/, "");
  if (value.includes(",")) {
    // Commas only as thousands separators: "1,650" yes, "1,65" no.
    if (!/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(value)) return null;
    value = value.replaceAll(",", "");
  }
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const [, whole, fraction = ""] = match;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** Cents as the price field shows them: "1650", "12.50". */
export const centsToInput = (cents: number) =>
  cents % 100 === 0
    ? String(cents / 100)
    : `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

/** A whole number written plainly, within bounds; `null` otherwise. */
export function parseWhole(
  input: string,
  min: number,
  max: number,
): number | null {
  const value = input.trim();
  if (!/^\d{1,9}$/.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? number : null;
}

/** A database id from a route param or hidden field; `null` if malformed. */
export const parseId = (input: unknown): number | null =>
  typeof input === "string" && /^[1-9]\d{0,8}$/.test(input)
    ? Number(input)
    : null;

function isAllowedImage(src: string): boolean {
  try {
    const url = new URL(src);
    return (
      url.protocol === "https:" &&
      url.hostname === IMAGE_HOST &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/**
 * Validates the product form. `withSlug` is for creation; on edit the slug
 * is not read at all, so a tampered form can't rename a product.
 */
export function parseProductForm(
  formData: FormData,
  { withSlug }: { withSlug: boolean },
): Parsed<NewProductInput, ProductField> {
  const errors: FieldErrors<ProductField> = {};
  const L = PRODUCT_LIMITS;

  const name = text(formData, "name").trim();
  if (!name) errors.name = "Enter a name.";
  else if (name.length > L.name)
    errors.name = `Use at most ${L.name} characters.`;

  const slug = withSlug ? text(formData, "slug").trim() : "";
  if (withSlug) {
    if (!slug) errors.slug = "Enter a slug.";
    else if (slug.length > L.slug)
      errors.slug = `Use at most ${L.slug} characters.`;
    else if (!SLUG_PATTERN.test(slug))
      errors.slug =
        "Use lower-case letters and numbers separated by single hyphens.";
  }

  const priceCents = dollarsToCents(text(formData, "price"));
  if (priceCents === null)
    errors.price = "Enter a price in dollars, like 1650 or 89.50.";
  else if (priceCents <= 0) errors.price = "The price must be more than $0.";
  else if (priceCents > L.priceCents)
    errors.price = "The price must be at most $999,999.99.";

  const categoryId = parseId(text(formData, "categoryId"));
  if (categoryId === null) errors.categoryId = "Choose a category.";

  const description = text(formData, "description").trim();
  if (!description) errors.description = "Enter a description.";
  else if (description.length > L.description)
    errors.description = `Use at most ${L.description} characters.`;

  const details = text(formData, "details")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (details.length > L.details)
    errors.details = `List at most ${L.details} details.`;
  else if (details.some((line) => line.length > L.detail))
    errors.details = `Keep each detail to ${L.detail} characters.`;

  const sizeList = [
    ...new Set(
      text(formData, "sizes")
        .split(",")
        .map((size) => size.trim())
        .filter(Boolean),
    ),
  ];
  if (sizeList.length > L.sizes)
    errors.sizes = `List at most ${L.sizes} sizes.`;
  else if (sizeList.some((size) => size.length > L.size || size.includes("|")))
    errors.sizes = `Keep each size to ${L.size} characters, without "|".`;

  const tag = text(formData, "tag").trim();
  if (tag.length > L.tag) errors.tag = `Use at most ${L.tag} characters.`;

  const src = text(formData, "imageSrc").trim();
  if (!isAllowedImage(src))
    errors.imageSrc = `Use an https://${IMAGE_HOST}/ image URL.`;
  const alt = text(formData, "imageAlt").trim();
  if (!alt) errors.imageAlt = "Describe the image for people who can't see it.";
  else if (alt.length > L.alt)
    errors.imageAlt = `Use at most ${L.alt} characters.`;
  const width = parseWhole(text(formData, "imageWidth"), 1, L.imageDimension);
  if (width === null)
    errors.imageWidth = `Enter the width in pixels (1–${L.imageDimension}).`;
  const height = parseWhole(text(formData, "imageHeight"), 1, L.imageDimension);
  if (height === null)
    errors.imageHeight = `Enter the height in pixels (1–${L.imageDimension}).`;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      slug,
      name,
      priceCents: priceCents!,
      categoryId: categoryId!,
      description,
      details,
      sizes: sizeList.length > 0 ? sizeList : null,
      tag: tag || null,
      image: { src, alt, width: width!, height: height! },
    },
  };
}

export type StockField = "amount" | "note";

/** An admin stock change: an absolute count, or units added or removed. */
export type StockChange =
  | { mode: "set"; quantity: number; expected: number }
  | { mode: "adjust"; delta: number };
export type StockChangeInput = { change: StockChange; note: string | null };

/**
 * The stock form. `mode` is "set" (a count: `amount` is the new quantity,
 * `expected` the quantity the admin was looking at, so the write can refuse
 * if checkout changed it meanwhile) or "adjust" (`amount` is a signed change
 * such as "+10" or "-2", applied to whatever stock is now). `note` is the
 * optional reason kept in the stock log.
 */
export function parseStockChange(
  formData: FormData,
): Parsed<StockChangeInput, StockField> {
  const max = PRODUCT_LIMITS.stock;
  const mode = text(formData, "mode");
  const amount = text(formData, "amount").trim();
  const note = text(formData, "note").trim();
  if (note.length > PRODUCT_LIMITS.stockNote) {
    return {
      ok: false,
      errors: {
        note: `Keep the note to ${PRODUCT_LIMITS.stockNote} characters.`,
      },
    };
  }

  if (mode === "set") {
    const quantity = parseWhole(amount, 0, max);
    if (quantity === null) {
      return {
        ok: false,
        errors: {
          amount: `Enter a whole number from 0 to ${max.toLocaleString("en-US")}.`,
        },
      };
    }
    const expected = parseWhole(
      text(formData, "expected"),
      0,
      Number.MAX_SAFE_INTEGER,
    );
    if (expected === null)
      return {
        ok: false,
        errors: { amount: "Reload the page and try again." },
      };
    return {
      ok: true,
      value: { change: { mode, quantity, expected }, note: note || null },
    };
  }

  if (mode === "adjust") {
    const match = /^([+-]?)(\d{1,6})$/.exec(amount.replace(/^\u2212/, "-"));
    const size = match ? Number(match[2]) : 0;
    if (!match || size === 0 || size > max) {
      return {
        ok: false,
        errors: {
          amount: "Enter units to add or remove, like +10 or -2 (not 0).",
        },
      };
    }
    return {
      ok: true,
      value: {
        change: { mode, delta: match[1] === "-" ? -size : size },
        note: note || null,
      },
    };
  }

  return {
    ok: false,
    errors: { amount: "Choose whether to set or adjust stock." },
  };
}

export const stockFilterValues = [
  "all",
  "sold-out",
  "low",
  "in-stock",
] as const;
export type StockFilter = (typeof stockFilterValues)[number];

/** `?stock=` on the stock list; anything unknown means "all". */
export function parseStockFilter(
  value: string | string[] | undefined,
): StockFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return stockFilterValues.find((filter) => filter === raw) ?? "all";
}

/** `?q=` on the product list: trimmed, bounded, "" when absent. */
export function parseProductQuery(
  value: string | string[] | undefined,
): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? "").trim().slice(0, PRODUCT_LIMITS.query);
}

export { toContainsPattern } from "@/lib/like-pattern";
