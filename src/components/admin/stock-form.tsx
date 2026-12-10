"use client";

import { useActionState, useId } from "react";
import {
  changeStockAction,
  type StockFormState,
} from "@/app/admin/stock/actions";
import { LiveStatus } from "@/components/live-status";
import { PRODUCT_LIMITS } from "@/lib/admin-core";
import { availabilityLabel } from "@/lib/stock";

type Props = {
  productId: number;
  productName: string;
  quantity: number;
  /** The page to return to if the session ran out. */
  from: string;
  /** One line for a table row; otherwise the full form for the edit page. */
  compact?: boolean;
};

function submitLabel(pending: boolean, compact: boolean): string {
  if (pending) return "Saving…";
  return compact ? "Save" : "Update stock";
}

/**
 * Changes a product's stock, which is what makes it available: the storefront
 * shows "Out of stock" at 0 and "Low stock — only N left" at a few units.
 *
 * - "Adjust" adds or removes units ("+10" delivered, "-2" damaged) relative
 *   to whatever stock is by then, so it never conflicts with a checkout.
 * - "Set" is for a count. The quantity the admin was looking at goes along
 *   as `expected`, and the server refuses if a checkout changed it meanwhile.
 *
 * Every change is logged with the admin and the optional note. Ids come from
 * `useId`, so the form can appear once per row of a table.
 */
export function StockForm({
  productId,
  productName,
  quantity,
  from,
  compact = false,
}: Props) {
  const [state, action, pending] = useActionState<StockFormState, FormData>(
    changeStockAction,
    {},
  );
  const id = useId();
  // Always the page's number: actions refresh the page, so this is current
  // even after another row's save or a checkout.
  const current = quantity;
  const values = state.values ?? { mode: "adjust", amount: "", note: "" };
  const amountError = state.errors?.amount;
  const noteError = state.errors?.note;
  const describedBy = (error: string | undefined, name: string) =>
    error ? `${id}-${name}-error` : compact ? undefined : `${id}-${name}-hint`;

  return (
    <div className={compact ? "flex flex-col gap-1" : "flex flex-col gap-4"}>
      {!compact && (
        <p className="text-sm">
          Now: <span className="tabular-nums">{current}</span> in stock ·{" "}
          <span className="text-muted">{availabilityLabel(current)}</span>
        </p>
      )}
      {/* Remounted per result so inputs start from the server's values; the
          status below stays mounted so screen readers announce it. */}
      <form
        key={state.at ?? 0}
        action={action}
        noValidate
        className={
          compact
            ? "flex flex-wrap items-end gap-2"
            : "flex flex-wrap items-end gap-4"
        }
      >
        <input type="hidden" name="id" value={productId} />
        <input type="hidden" name="expected" value={current} />
        <input type="hidden" name="from" value={from} />

        <div className={compact ? "w-24" : "field w-32"}>
          <label
            htmlFor={`${id}-mode`}
            className={compact ? "sr-only" : "field__label"}
          >
            {compact ? `Change type for ${productName}` : "Change"}
          </label>
          <select
            id={`${id}-mode`}
            name="mode"
            defaultValue={values.mode}
            className="field__input"
          >
            <option value="adjust">Adjust by</option>
            <option value="set">Set to</option>
          </select>
        </div>

        <div className={compact ? "w-20" : "field w-32"}>
          <label
            htmlFor={`${id}-amount`}
            className={compact ? "sr-only" : "field__label"}
          >
            {compact ? `Amount for ${productName}` : "Amount"}
          </label>
          <input
            id={`${id}-amount`}
            name="amount"
            defaultValue={values.amount}
            inputMode="text"
            placeholder="+10"
            autoComplete="off"
            className="field__input tabular-nums"
            aria-invalid={amountError ? true : undefined}
            aria-describedby={describedBy(amountError, "amount")}
          />
        </div>

        <div
          className={compact ? "hidden w-40 xl:block" : "field min-w-48 flex-1"}
        >
          <label
            htmlFor={`${id}-note`}
            className={compact ? "sr-only" : "field__label"}
          >
            {compact ? `Note for ${productName} (optional)` : "Note (optional)"}
          </label>
          <input
            id={`${id}-note`}
            name="note"
            defaultValue={values.note}
            maxLength={PRODUCT_LIMITS.stockNote}
            placeholder={compact ? "Note" : "e.g. Supplier delivery #4411"}
            className="field__input"
            aria-invalid={noteError ? true : undefined}
            aria-describedby={describedBy(noteError, "note")}
          />
        </div>

        <button
          type="submit"
          className={
            compact
              ? "btn btn-secondary min-h-0 px-3 py-2"
              : "btn btn-secondary"
          }
          disabled={pending}
        >
          {submitLabel(pending, compact)}
          {compact && <span className="sr-only"> stock for {productName}</span>}
        </button>
      </form>

      {amountError && (
        <p id={`${id}-amount-error`} className="text-xs text-danger">
          {amountError}
        </p>
      )}
      {noteError && (
        <p id={`${id}-note-error`} className="text-xs text-danger">
          {noteError}
        </p>
      )}
      {!compact && !amountError && (
        <p id={`${id}-amount-hint`} className="field__hint">
          Adjust adds or removes units (+10 delivered, -2 damaged). Set replaces
          the number after a count; 0 marks it out of stock. Up to{" "}
          {PRODUCT_LIMITS.stock.toLocaleString("en-US")}.
        </p>
      )}
      {!compact && !noteError && (
        <p id={`${id}-note-hint`} className="sr-only">
          Saved in the stock history with your name.
        </p>
      )}
      <LiveStatus
        message={state.message ?? ""}
        at={state.at ?? 0}
        className={`text-sm ${state.ok ? "text-ink" : "text-danger"} ${compact ? "text-xs" : ""}`}
      />
    </div>
  );
}
