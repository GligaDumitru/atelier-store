"use server";

// Product writes for the admin area. Server actions are public POST endpoints:
// anyone can call one with any form data, whatever the UI shows. So each
// action checks the admin role first, before reading its input, then runs
// every field through `src/lib/admin-core.ts` before anything is written.

import { updateTag } from "next/cache";
import { redirect } from "next/navigation";
import {
  type FieldErrors,
  type ProductField,
  type StockField,
  formValues,
  parseId,
  parseProductForm,
  parseStockForm,
  productFields,
} from "@/lib/admin-core";
import { createProduct, setStock, updateProduct } from "@/lib/admin";
import { requireAdmin } from "@/lib/session";

export type ProductFormState = {
  /** Changes on every result, so the form re-renders with `values`. */
  at?: number;
  ok?: boolean;
  message?: string;
  errors?: FieldErrors<ProductField>;
  values?: Record<ProductField, string>;
  /** The saved version, for the next edit's concurrency check. */
  version?: string;
};

export type StockFormState = {
  at?: number;
  ok?: boolean;
  message?: string;
  errors?: FieldErrors<StockField>;
  /** The quantity now in the database; the next save is checked against it. */
  quantity?: number;
};

const FAILED = "Something went wrong. Nothing was saved; try again.";
const INVALID = "Check the highlighted fields.";

/** Storefront reads of this product are cached; drop them after a change. */
function invalidateProduct(slug: string) {
  updateTag("products");
  updateTag(`product:${slug}`);
}

export async function createProductAction(
  _previous: ProductFormState,
  formData: FormData,
): Promise<ProductFormState> {
  await requireAdmin("/admin/products/new");

  const values = formValues(formData, productFields);
  const parsed = parseProductForm(formData, { withSlug: true });
  if (!parsed.ok) {
    return { at: Date.now(), message: INVALID, errors: parsed.errors, values };
  }

  let result;
  try {
    result = await createProduct(parsed.value);
  } catch (error) {
    console.error("[admin] create product failed", error);
    return { at: Date.now(), message: FAILED, values };
  }
  if (!result.ok) {
    const errors: FieldErrors<ProductField> =
      result.reason === "slug-taken"
        ? { slug: "Another product already uses this slug." }
        : { categoryId: "Choose a category inside a department." };
    return { at: Date.now(), message: INVALID, errors, values };
  }

  invalidateProduct(result.slug);
  redirect(`/admin/products/${result.id}?created=1`);
}

export async function updateProductAction(
  _previous: ProductFormState,
  formData: FormData,
): Promise<ProductFormState> {
  await requireAdmin("/admin/products");

  const values = formValues(formData, productFields);
  const id = parseId(formData.get("id"));
  const version = formData.get("version");
  if (id === null || typeof version !== "string" || Number.isNaN(Date.parse(version))) {
    return { at: Date.now(), message: "Reload the page and try again.", values };
  }

  const parsed = parseProductForm(formData, { withSlug: false });
  if (!parsed.ok) {
    return { at: Date.now(), message: INVALID, errors: parsed.errors, values, version };
  }

  let result;
  try {
    result = await updateProduct(id, version, parsed.value);
  } catch (error) {
    console.error("[admin] update product failed", error);
    return { at: Date.now(), message: FAILED, values, version };
  }
  if (!result.ok) {
    switch (result.reason) {
      case "stale":
        return {
          at: Date.now(),
          message:
            "Someone saved this product after you opened it. Reload to see their changes, then edit again.",
          values,
          version,
        };
      case "category":
        return {
          at: Date.now(),
          message: INVALID,
          errors: { categoryId: "Choose a category inside a department." },
          values,
          version,
        };
      default:
        return { at: Date.now(), message: "This product no longer exists.", values };
    }
  }

  invalidateProduct(result.slug);
  return { at: Date.now(), ok: true, message: "Saved.", values, version: result.version };
}

export async function updateStockAction(
  _previous: StockFormState,
  formData: FormData,
): Promise<StockFormState> {
  await requireAdmin("/admin/products");

  const id = parseId(formData.get("id"));
  if (id === null) return { at: Date.now(), message: "Reload the page and try again." };

  const parsed = parseStockForm(formData);
  if (!parsed.ok) return { at: Date.now(), errors: parsed.errors, message: INVALID };

  let result;
  try {
    result = await setStock(id, parsed.value.quantity, parsed.value.expected);
  } catch (error) {
    console.error("[admin] stock update failed", error);
    return { at: Date.now(), message: FAILED };
  }
  if (!result.ok) {
    if (result.reason === "not-found") {
      return { at: Date.now(), message: "This product no longer exists." };
    }
    return {
      at: Date.now(),
      quantity: result.current,
      message: `Stock changed to ${result.current} since you loaded the page, probably from a checkout. Nothing was saved; check the number and save again.`,
    };
  }

  invalidateProduct(result.slug);
  return {
    at: Date.now(),
    ok: true,
    quantity: result.quantity,
    message: `Stock set to ${result.quantity}.`,
  };
}
