"use client";

import Link from "next/link";
import { useActionState } from "react";
import { startCheckout } from "@/app/checkout/actions";
import { LiveStatus } from "@/components/live-status";
import { initialCheckoutState } from "@/lib/checkout-state";

function buttonLabel(pending: boolean, confirming: boolean): string {
  if (pending) return "Starting checkout…";
  if (confirming) return "Buy again anyway";
  return "Checkout";
}

/**
 * Sends no prices or quantities: the server action prices the bag from the
 * database and redirects to Stripe, or answers here when it can't.
 */
export function CheckoutButton() {
  const [state, formAction, pending] = useActionState(
    startCheckout,
    initialCheckoutState,
  );

  return (
    <form action={formAction} className="flex flex-col gap-2">
      {state.confirm && (
        <input type="hidden" name="confirm" value={state.confirm} />
      )}
      <button
        type="submit"
        className="btn btn-primary btn-block"
        disabled={pending}
      >
        {buttonLabel(pending, Boolean(state.confirm))}
      </button>
      <LiveStatus
        message={state.message}
        at={state.at}
        className={`min-h-4 text-xs ${state.ok ? "text-muted" : "text-danger"}`}
      />
      {state.href && (
        <Link href={state.href} className="link text-xs">
          View that order
        </Link>
      )}
    </form>
  );
}
