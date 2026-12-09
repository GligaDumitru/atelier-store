// Pure helpers for the order history pages, unit-tested in
// tests/orders-core.test.ts. No database or session access here.

import type { OrderShipping } from "@/db/schema";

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
export function takePage<T>(rows: T[], pageSize: number): { items: T[]; hasMore: boolean } {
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
