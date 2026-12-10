// Pure helpers for the order history pages, unit-tested in
// tests/orders-core.test.ts. No database or session access here.

import type { OrderShipping, OrderStatus } from "@/db/schema";

/** Orders per page on /account/orders. */
export const ORDERS_PAGE_SIZE = 10;
/** Recent orders previewed on /account. */
export const RECENT_ORDERS = 3;
/** Pages beyond this are refused rather than turned into huge OFFSETs. */
const MAX_PAGE = 1000;

/**
 * `?page=` is untrusted: anything that isn't a plain positive integer in
 * range falls back to page 1.
 */
export function parseOrderPage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^[1-9]\d{0,5}$/.test(raw)) return 1;
  const page = Number(raw);
  return page <= MAX_PAGE ? page : 1;
}

/**
 * Splits a `limit pageSize + 1` query result into the page and whether a
 * next page exists, so one query answers both.
 */
export function takePage<T>(
  rows: T[],
  pageSize: number,
): { items: T[]; hasMore: boolean } {
  return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

/** Short reference shown to shoppers; the full id stays in URLs. */
export const orderNumber = (id: string) => id.slice(0, 8).toUpperCase();

/** Address lines for display, skipping empty parts. */
export function addressLines(shipping: OrderShipping): string[] {
  const { line1, line2, city, state, postalCode, country } = shipping.address;
  const locality = [city, [state, postalCode].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  return [shipping.name, line1, line2, locality, country].filter(
    (line): line is string => Boolean(line),
  );
}

export type ProgressStep = {
  label: string;
  state: "done" | "current" | "upcoming";
};

/**
 * Where an order stands, as steps for the order page. Orders that ended
 * without payment, or need a manual check, also get an `outcome` shown in
 * place of the next step. Shipping isn't tracked yet, so the last step is
 * payment confirmation.
 */
export function orderProgress(status: OrderStatus): {
  steps: ProgressStep[];
  outcome: string | null;
} {
  const labels = ["Order placed", "Payment submitted", "Payment confirmed"];
  const reached: Record<OrderStatus, number> = {
    pending: 1,
    processing: 2,
    paid: 3,
    needs_review: 2,
    failed: 2,
    expired: 1,
    cancelled: 1,
  };
  const outcome: Partial<Record<OrderStatus, string>> = {
    needs_review: "Under review",
    failed: "Payment failed",
    expired: "Checkout expired",
    cancelled: "Checkout cancelled",
  };

  const ended = status in outcome;
  const steps = labels.map((label, index): ProgressStep => {
    if (index < reached[status]) return { label, state: "done" };
    if (index === reached[status] && !ended) return { label, state: "current" };
    return { label, state: "upcoming" };
  });
  return { steps, outcome: outcome[status] ?? null };
}
