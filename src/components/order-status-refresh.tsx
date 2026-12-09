"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const EVERY_MS = 4_000;
const GIVE_UP_AFTER_MS = 2 * 60_000;

/**
 * While Stripe confirms a payment, re-fetches the order page (server data
 * only, no full reload) so the status updates without the shopper pressing
 * refresh. Renders nothing; the page's live region announces the change.
 * Stops when the order leaves `processing` (this unmounts) or after two
 * minutes, after which the page copy still says to refresh.
 */
export function OrderStatusRefresh() {
  const router = useRouter();

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - started > GIVE_UP_AFTER_MS) {
        clearInterval(timer);
        return;
      }
      router.refresh();
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [router]);

  return null;
}
