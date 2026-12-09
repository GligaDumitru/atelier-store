// Order reads for the account pages. Never `use cache`d: status changes
// (webhook, cancel) must show on the next request, and every read is scoped
// to the signed-in owner.
//
// Pages render these mapped types, not row types; money is mapped to display
// units here so components call `formatPrice` and never divide cents.

import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { type OrderStatus, orderItems, orders } from "@/db/schema";

export type OrderLine = {
  slug: string;
  name: string;
  size: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
};

export type OrderSummary = {
  id: string;
  status: OrderStatus;
  total: number;
  createdAt: Date;
};

export type Order = OrderSummary & {
  subtotal: number;
  shipping: number;
  lines: OrderLine[];
};

const units = (cents: number) => cents / 100;

export async function getOrderForUser(
  userId: string,
  orderId: string,
): Promise<Order | null> {
  const row = await db.query.orders.findFirst({
    columns: {
      id: true,
      status: true,
      subtotalCents: true,
      shippingCents: true,
      totalCents: true,
      createdAt: true,
    },
    with: {
      items: {
        columns: {
          slug: true,
          name: true,
          size: true,
          quantity: true,
          unitPriceCents: true,
          lineTotalCents: true,
        },
        orderBy: asc(orderItems.id),
      },
    },
    where: and(eq(orders.id, orderId), eq(orders.userId, userId)),
  });
  if (!row) return null;

  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt,
    subtotal: units(row.subtotalCents),
    shipping: units(row.shippingCents),
    total: units(row.totalCents),
    lines: row.items.map((item) => ({
      slug: item.slug,
      name: item.name,
      size: item.size,
      quantity: item.quantity,
      unitPrice: units(item.unitPriceCents),
      lineTotal: units(item.lineTotalCents),
    })),
  };
}

export async function listOrdersForUser(userId: string): Promise<OrderSummary[]> {
  const rows = await db.query.orders.findMany({
    columns: { id: true, status: true, totalCents: true, createdAt: true },
    where: eq(orders.userId, userId),
    orderBy: desc(orders.createdAt),
    limit: 20,
  });
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    total: units(row.totalCents),
    createdAt: row.createdAt,
  }));
}

/** Shopper-facing wording for each status. */
export const orderStatusCopy: Record<OrderStatus, { label: string; detail: string }> = {
  pending: {
    label: "Awaiting payment",
    detail: "Your checkout is still open. Items are held for you until it expires.",
  },
  processing: {
    label: "Confirming payment",
    detail: "Thank you. We're waiting for Stripe to confirm your payment — refresh this page in a moment.",
  },
  paid: { label: "Paid", detail: "Payment confirmed. We'll let you know when it ships." },
  failed: { label: "Payment failed", detail: "Your payment didn't go through, so no charge was made." },
  expired: { label: "Expired", detail: "This checkout timed out before payment. No charge was made." },
  cancelled: { label: "Cancelled", detail: "You left checkout before paying. No charge was made." },
  needs_review: {
    label: "Under review",
    detail: "We're checking this order and will be in touch shortly.",
  },
};
