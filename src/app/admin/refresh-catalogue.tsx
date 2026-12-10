"use client";

import { useActionState } from "react";
import { refreshCatalogue, type ActionState } from "./actions";

export function RefreshCatalogue() {
  const [state, action, pending] = useActionState<ActionState>(
    refreshCatalogue,
    {},
  );

  return (
    <form action={action} className="flex flex-wrap items-center gap-4">
      <button type="submit" className="btn btn-secondary" disabled={pending}>
        {pending ? "Refreshing…" : "Refresh catalogue cache"}
      </button>
      <p role="status" className="text-xs text-muted">
        {state.refreshedAt &&
          `Refreshed at ${new Date(state.refreshedAt).toLocaleTimeString()}`}
      </p>
    </form>
  );
}
