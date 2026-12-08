"use client";

import { useActionState } from "react";
import { removeFromCart, setCartQuantity } from "@/app/cart/actions";
import { LiveStatus } from "@/components/live-status";
import { initialCartState } from "@/lib/cart-state";

/**
 * − / quantity / + and Remove for one cart line. Plain forms posting to
 * server actions, so they work before hydration too. The buttons only send
 * the line key and the quantity wanted; the server clamps it to stock.
 */
export function CartLineControls({
  lineKey,
  name,
  quantity,
  maxQuantity,
}: {
  lineKey: string;
  name: string;
  quantity: number;
  maxQuantity: number;
}) {
  const [updateState, updateAction, updating] = useActionState(
    setCartQuantity,
    initialCartState,
  );
  const [removeState, removeAction, removing] = useActionState(
    removeFromCart,
    initialCartState,
  );
  const pending = updating || removing;
  const latest = updateState.at >= removeState.at ? updateState : removeState;
  const atMax = quantity >= maxQuantity;

  const stepper =
    "inline-flex size-10 cursor-pointer items-center justify-center text-lg transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-30";

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-4">
        <form
          action={updateAction}
          className="inline-flex items-center border border-ink"
          aria-busy={pending || undefined}
        >
          <input type="hidden" name="key" value={lineKey} />
          <button
            type="submit"
            name="quantity"
            value={quantity - 1}
            className={stepper}
            disabled={pending}
            // Same name at every quantity, so it never duplicates the Remove
            // button's name; at 1 it still removes the line server-side.
            aria-label={`Decrease quantity of ${name}`}
          >
            −
          </button>
          <span
            className="min-w-8 text-center text-sm tabular-nums"
            aria-label={`Quantity ${quantity}`}
          >
            {quantity}
          </span>
          <button
            type="submit"
            name="quantity"
            value={quantity + 1}
            className={stepper}
            disabled={pending || atMax}
            aria-label={`Increase quantity of ${name}`}
            title={atMax ? "No more available" : undefined}
          >
            +
          </button>
        </form>

        <form action={removeAction}>
          <input type="hidden" name="key" value={lineKey} />
          <button
            type="submit"
            className="link cursor-pointer text-xs disabled:opacity-40"
            disabled={pending}
            aria-label={`Remove ${name}`}
          >
            Remove
          </button>
        </form>
      </div>

      {/* Sighted shoppers see the new number; screen readers hear it here
          (visually hidden on success). Refusals and caps stay visible. The
          element stays mounted — LiveStatus only changes its text. */}
      <LiveStatus
        message={
          !latest.at
            ? ""
            : latest.ok
              ? `Quantity of ${name} is now ${quantity}.`
              : latest.message
        }
        at={latest.at}
        className={latest.ok ? "sr-only" : "min-h-4 text-xs text-danger"}
      />
    </div>
  );
}
