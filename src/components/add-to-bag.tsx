"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { addToCart } from "@/app/cart/actions";
import { LiveStatus } from "@/components/live-status";
import { initialCartState } from "@/lib/cart-state";
import type { Product } from "@/lib/catalogue";

function buttonLabel(state: {
  soldOut: boolean;
  needsSize: boolean;
  pending: boolean;
}): string {
  if (state.soldOut) return "Out of stock";
  if (state.needsSize) return "Select a size";
  if (state.pending) return "Adding…";
  return "Add to bag";
}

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

  // Remember which size the latest result was for, so picking another size
  // clears "Added to bag" instead of implying the new size was added too.
  const [resultAt, setResultAt] = useState(state.at);
  const [resultSize, setResultSize] = useState<string | null>(null);
  if (state.at !== resultAt) {
    setResultAt(state.at);
    setResultSize(size);
  }
  const showResult = state.at > 0 && resultSize === size;

  const soldOut = product.stock.status === "out-of-stock";
  const needsSize = Boolean(product.sizes?.length) && size === null;

  return (
    <form action={formAction} className="flex flex-col gap-6">
      <input type="hidden" name="slug" value={product.slug} />
      <input type="hidden" name="size" value={size ?? ""} />

      {product.sizes && (
        <fieldset disabled={soldOut} className="flex flex-col gap-3">
          <legend className="heading-caps mb-3">Size</legend>
          <div
            role="radiogroup"
            aria-label="Size"
            className="flex flex-wrap gap-2"
          >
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
          {buttonLabel({ soldOut, needsSize, pending })}
        </button>
        <div className="flex min-h-4 flex-wrap items-baseline gap-x-2 text-xs">
          <LiveStatus
            message={showResult ? state.message : ""}
            at={state.at}
            className={state.ok ? "text-muted" : "text-danger"}
          />
          {showResult && state.count > 0 && (
            <Link href="/cart" className="link text-ink">
              View bag ({state.count})
            </Link>
          )}
        </div>
      </div>
    </form>
  );
}
