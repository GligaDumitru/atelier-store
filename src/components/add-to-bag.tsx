"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { addToCart } from "@/app/cart/actions";
import type { Product } from "@/lib/catalogue";
import { initialCartState } from "@/lib/cart-state";

/**
 * Size picker + add button. The server action re-reads the product, checks
 * the size and current stock, and decides what actually lands in the bag;
 * this component only sends the slug and size and shows the answer.
 */
export function AddToBag({ product }: { product: Product }) {
  const [size, setSize] = useState<string | null>(null);
  const [state, formAction, pending] = useActionState(
    addToCart,
    initialCartState,
  );

  const soldOut = product.stock.status === "out-of-stock";
  const needsSize = Boolean(product.sizes?.length) && size === null;

  return (
    <form action={formAction} className="flex flex-col gap-6">
      <input type="hidden" name="slug" value={product.slug} />
      <input type="hidden" name="size" value={size ?? ""} />

      {product.sizes && (
        <fieldset disabled={soldOut} className="flex flex-col gap-3">
          <legend className="heading-caps mb-3">Size</legend>
          <div role="radiogroup" aria-label="Size" className="flex flex-wrap gap-2">
            {product.sizes.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={size === value}
                onClick={() => setSize(value)}
                className="option min-h-control min-w-14 cursor-pointer px-4 text-sm transition-colors hover:border-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                {value}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="submit"
          className="btn btn-primary btn-block"
          disabled={soldOut || needsSize || pending}
        >
          {soldOut
            ? "Out of stock"
            : needsSize
              ? "Select a size"
              : pending
                ? "Adding…"
                : "Add to bag"}
        </button>
        <p
          key={state.at}
          role="status"
          className={`min-h-4 text-xs ${state.ok ? "text-muted" : "text-danger"}`}
        >
          {state.message}
          {state.count > 0 && state.message && (
            <>
              {" "}
              <Link href="/cart" className="link text-ink">
                View bag ({state.count})
              </Link>
            </>
          )}
        </p>
      </div>
    </form>
  );
}
