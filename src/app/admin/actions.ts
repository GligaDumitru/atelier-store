"use server";

import { updateTag } from "next/cache";
import { requireAdmin } from "@/lib/session";

export type ActionState = { refreshedAt?: string };

/**
 * Drops every cached catalogue read so the storefront re-reads stock and
 * prices from the database (e.g. after editing rows in Drizzle Studio).
 *
 * Server actions are public POST endpoints: anyone can call one with any
 * arguments, whatever the UI shows. So the admin check comes first, here,
 * not in the page that renders the button.
 */
export async function refreshCatalogue(): Promise<ActionState> {
  await requireAdmin("/admin");

  updateTag("products");
  updateTag("categories");
  return { refreshedAt: new Date().toISOString() };
}
