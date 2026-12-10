"use server";

// Admin stock changes, used by /admin/stock and the product edit page. Server
// actions are public POST endpoints, so the admin check comes first; every
// field then goes through `parseStockChange`. The one exception is `from`,
// read only to pick an allowlisted sign-in return page (see `returnPath`):
// it does no work and touches no data.
import { refresh, updateTag } from "next/cache";
import { changeStock } from "@/lib/admin";
import {
  parseId,
  parseStockChange,
  PRODUCT_LIMITS,
  type FieldErrors,
  type StockField,
} from "@/lib/admin-core";
import { log } from "@/lib/log";
import { requireAdmin } from "@/lib/session";

export type StockFormState = {
  /** Changes on every result, so the form re-renders. */
  at?: number;
  ok?: boolean;
  message?: string;
  errors?: FieldErrors<StockField>;
  /**
   * What was submitted, so a refused change keeps the admin's input. The
   * current quantity is not here: every result calls `refresh()`, and the
   * form reads it from the page's props, so it can never go stale.
   */
  values?: { mode: string; amount: string; note: string };
};

const FAILED = "Something went wrong. Nothing was saved; try again.";

/**
 * Where to send an admin whose session ran out, so they come back to the page
 * they were on. Only admin stock pages are allowed: the value is untrusted.
 */
function returnPath(value: FormDataEntryValue | null): string {
  return typeof value === "string" &&
    /^\/admin\/(stock|products\/[1-9]\d{0,8})$/.test(value)
    ? value
    : "/admin/stock";
}

export async function changeStockAction(
  _previous: StockFormState,
  formData: FormData,
): Promise<StockFormState> {
  const admin = await requireAdmin(returnPath(formData.get("from")));

  const field = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value.slice(0, 300) : "";
  };
  const values = {
    mode: field("mode"),
    amount: field("amount"),
    note: field("note"),
  };

  const id = parseId(formData.get("id"));
  if (id === null)
    return { at: Date.now(), message: "Reload the page and try again." };

  const parsed = parseStockChange(formData);
  if (!parsed.ok) {
    return {
      at: Date.now(),
      errors: parsed.errors,
      message: "Check the highlighted field.",
      values,
    };
  }

  let result;
  try {
    result = await changeStock(id, parsed.value.change, {
      userId: admin.id,
      note: parsed.value.note,
    });
  } catch (error) {
    log.error("admin.stock_change_failed", { productId: id }, error);
    return { at: Date.now(), message: FAILED, values };
  }

  if (!result.ok) {
    switch (result.reason) {
      case "stale":
        refresh();
        return {
          at: Date.now(),
          message: `Stock changed to ${result.current} since you loaded the page, probably from a checkout. Nothing was saved. Save again to set it to your number, or use Adjust.`,
          values,
        };
      case "out-of-range":
        refresh();
        return {
          at: Date.now(),
          errors: {
            amount: `That would take stock below 0 or above ${PRODUCT_LIMITS.stock.toLocaleString("en-US")}.`,
          },
          message: `Nothing was saved. Stock is ${result.current}.`,
          values,
        };
      default:
        return { at: Date.now(), message: "This product no longer exists." };
    }
  }

  // Redraw the page's on-hand, reserved and history figures.
  refresh();
  if (!result.changed) {
    return {
      at: Date.now(),
      ok: true,
      message: `Stock is already ${result.quantity}. Nothing changed.`,
    };
  }
  // Storefront reads of this product are cached; drop them.
  updateTag("products");
  updateTag(`product:${result.slug}`);
  return {
    at: Date.now(),
    ok: true,
    message: `Stock is now ${result.quantity}.`,
  };
}
