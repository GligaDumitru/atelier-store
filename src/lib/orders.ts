// Order reads for the account pages. Never `use cache`d: status changes
// (webhook, cancel) must show on the next request, and every read is scoped
// to the signed-in owner.
//
// Pages render these mapped types, not row types; money is mapped to display
// units here so components call `formatPrice` and never divide cents.

import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  orderItems,
  orders,
  productImages,
  type OrderShipping,
  type OrderStatus,
} from "@/db/schema";
import { takePage } from "@/lib/orders-core";

export type OrderLine = {
  slug: string;
  /** Current product slug, or null once the product is deleted (no link). */
  productSlug: string | null;
  /** Listing image of the product as it is now; null if deleted or none. */
  image: { src: string; alt: string } | null;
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
  /** Units across all lines, not line count. */
  itemCount: number;
  createdAt: Date;
};

export type Order = Omit<OrderSummary, "itemCount"> & {
  subtotal: number;
  shipping: number;
  paidAt: Date | null;
  /** Null until Stripe reports the session complete. */
  shippingAddress: OrderShipping | null;
  lines: OrderLine[];
};

export type OrderPage = {
  orders: OrderSummary[];
  page: number;
  hasMore: boolean;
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
      paidAt: true,
      shipping: true,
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
        with: {
          // Null once the product is deleted; the snapshot above survives.
          product: {
            columns: { slug: true },
            with: {
              images: {
                columns: { src: true, alt: true },
                where: eq(productImages.position, 0),
                limit: 1,
              },
            },
          },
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
    paidAt: row.paidAt,
    shippingAddress: row.shipping,
    lines: row.items.map((item) => ({
      slug: item.slug,
      productSlug: item.product?.slug ?? null,
      image: item.product?.images[0] ?? null,
      name: item.name,
      size: item.size,
      quantity: item.quantity,
      unitPrice: units(item.unitPriceCents),
      lineTotal: units(item.lineTotalCents),
    })),
  };
}

/**
 * One page of the owner's orders, newest first. Scoped by `user_id` in SQL,
 * so another customer's order can never appear. `id` breaks ties between
 * orders created in the same instant, keeping pages stable.
 */
export async function listOrdersForUser(
  userId: string,
  { page = 1, pageSize }: { page?: number; pageSize: number },
): Promise<OrderPage> {
  const rows = await db
    .select({
      id: orders.id,
      status: orders.status,
      totalCents: orders.totalCents,
      createdAt: orders.createdAt,
      itemCount: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
    })
    .from(orders)
    .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(eq(orders.userId, userId))
    .groupBy(orders.id)
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);

  const { items, hasMore } = takePage(rows, pageSize);
  return {
    page,
    hasMore,
    orders: items.map((row) => ({
      id: row.id,
      status: row.status,
      total: units(row.totalCents),
      itemCount: Number(row.itemCount),
      createdAt: row.createdAt,
    })),
  };
}

/** Shopper-facing wording for each status. */
export const orderStatusCopy: Record<
  OrderStatus,
  { label: string; detail: string }
> = {
  pending: {
    label: "Awaiting payment",
    detail:
      "Your checkout is still open. Items are held for you until it expires.",
  },
  processing: {
    label: "Confirming payment",
    detail:
      "Thank you. We're waiting for Stripe to confirm your payment — refresh this page in a moment.",
  },
  paid: {
    label: "Paid",
    detail: "Payment confirmed. We'll let you know when it ships.",
  },
  failed: {
    label: "Payment failed",
    detail: "Your payment didn't go through, so no charge was made.",
  },
  expired: {
    label: "Expired",
    detail: "This checkout timed out before payment. No charge was made.",
  },
  cancelled: {
    label: "Cancelled",
    detail: "You left checkout before paying. No charge was made.",
  },
  needs_review: {
    label: "Under review",
    detail: "We're checking this order and will be in touch shortly.",
  },
};
