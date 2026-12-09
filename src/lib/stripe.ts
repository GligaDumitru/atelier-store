// The one Stripe client. Server-only: the key must never reach the browser.
//
// Created lazily so importing this module (e.g. during `next build`, or from
// a test) does not need STRIPE_SECRET_KEY; the first real call does.

import "server-only";
import Stripe from "stripe";

let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (client) return client;

  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");

  client = new Stripe(key, {
    // Pinned so a Dashboard default change can't alter payloads under us.
    apiVersion: "2026-11-18.endive",
    appInfo: { name: "atelier-store" },
    // Bounded so a retry still fits the session's expires_at slack.
    timeout: 20_000,
    maxNetworkRetries: 1,
  });
  return client;
}

/**
 * Absolute origin for Stripe's success/cancel URLs. Taken from config, never
 * from request headers, so a spoofed Host can't redirect shoppers elsewhere.
 */
export function appOrigin(): string {
  const url = process.env.BETTER_AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (!url) throw new Error("BETTER_AUTH_URL or NEXT_PUBLIC_APP_URL must be set");
  return new URL(url).origin;
}
