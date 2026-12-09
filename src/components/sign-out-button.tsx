"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth-client";

export function SignOutButton() {
  const [pending, setPending] = useState(false);

  return (
    <button
      type="button"
      className="btn btn-secondary"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        // Deletes the session row and clears the cookie. Then a full page
        // load, so no page prefetched while signed in (for example the
        // account page) can be served from the client cache afterwards.
        await authClient.signOut();
        // A full load is the point here: router.push would keep the cache.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/");
      }}
    >
      {pending ? "Signing out…" : "Sign out"}
    </button>
  );
}
