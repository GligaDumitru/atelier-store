"use client";

import { useActionState } from "react";
import { LiveStatus } from "@/components/live-status";
import { type StockFormState, updateStockAction } from "@/app/admin/products/actions";
import { PRODUCT_LIMITS } from "@/lib/admin-core";
import { availabilityLabel } from "@/lib/stock";

/**
 * Sets a product's stock quantity, which is what makes it available: the
 * storefront shows "Sold out" at 0 and "Low stock" at a few units. The
 * quantity the admin was looking at goes along as `expected`, so the server
 * refuses if a checkout changed it in between.
 */
export function StockForm({ productId, quantity }: { productId: number; quantity: number }) {
  const [state, action, pending] = useActionState<StockFormState, FormData>(
    updateStockAction,
    {},
  );
  const current = state.quantity ?? quantity;
  const error = state.errors?.quantity;

  return (
    <form key={state.at ?? 0} action={action} noValidate className="flex flex-col gap-4">
      <input type="hidden" name="id" value={productId} />
      <input type="hidden" name="expected" value={current} />
      <p className="text-sm">
        Now: <span className="tabular-nums">{current}</span> in stock ·{" "}
        <span className="text-muted">{availabilityLabel(current)}</span>
      </p>
      <div className="flex flex-wrap items-end gap-4">
        <div className="field w-40">
          <label htmlFor="stock-quantity" className="field__label">
            New quantity
          </label>
          <input
            id="stock-quantity"
            name="quantity"
            defaultValue={current}
            inputMode="numeric"
            className="field__input tabular-nums"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "stock-quantity-error" : "stock-quantity-hint"}
          />
        </div>
        <button type="submit" className="btn btn-secondary" disabled={pending}>
          {pending ? "Saving…" : "Update stock"}
        </button>
      </div>
      {error ? (
        <p id="stock-quantity-error" className="text-xs text-danger">
          {error}
        </p>
      ) : (
        <p id="stock-quantity-hint" className="field__hint">
          0 marks it sold out. Up to {PRODUCT_LIMITS.stock.toLocaleString("en-US")}.
        </p>
      )}
      <LiveStatus
        message={state.message ?? ""}
        at={state.at ?? 0}
        className={`text-sm ${state.ok ? "text-ink" : "text-danger"}`}
      />
    </form>
  );
}
