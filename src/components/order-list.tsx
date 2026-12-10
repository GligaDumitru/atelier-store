import Link from "next/link";
import { formatPrice } from "@/lib/catalogue";
import { orderStatusCopy, type OrderSummary } from "@/lib/orders";
import { orderNumber } from "@/lib/orders-core";

const orderDate = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(date);

const items = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;

/**
 * The signed-in shopper's orders as a table: date, order number, payment
 * status, item count and total, each linking to the order's own page.
 * Callers pass orders already scoped to that shopper.
 */
export function OrderList({
  orders,
  caption,
}: {
  orders: OrderSummary[];
  caption: string;
}) {
  if (orders.length === 0) {
    return (
      <p className="rule-strong pt-4 text-sm text-muted">No orders yet.</p>
    );
  }

  return (
    <table className="rule-strong w-full text-left text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead className="text-xs text-muted">
        <tr className="border-b">
          <th scope="col" className="py-3 pr-4 font-normal">
            Date
          </th>
          <th scope="col" className="py-3 pr-4 font-normal">
            Order
          </th>
          <th scope="col" className="py-3 pr-4 font-normal">
            Payment
          </th>
          <th
            scope="col"
            className="hidden py-3 pr-4 font-normal sm:table-cell"
          >
            Items
          </th>
          <th scope="col" className="py-3 pr-4 text-right font-normal">
            Total
          </th>
          <th scope="col" className="py-3 text-right font-normal">
            <span className="sr-only">Details</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {orders.map((order) => {
          const number = orderNumber(order.id);
          return (
            <tr key={order.id} className="border-b">
              <td className="py-3 pr-4 whitespace-nowrap">
                <time dateTime={order.createdAt.toISOString()}>
                  {orderDate(order.createdAt)}
                </time>
              </td>
              <td className="py-3 pr-4 font-mono text-xs">{number}</td>
              <td className="py-3 pr-4">
                {orderStatusCopy[order.status].label}
              </td>
              <td className="hidden py-3 pr-4 text-muted sm:table-cell">
                {items(order.itemCount)}
              </td>
              <td className="py-3 pr-4 text-right tabular-nums">
                {formatPrice(order.total)}
              </td>
              <td className="py-3 text-right">
                <Link
                  href={`/account/orders/${order.id}`}
                  className="link-nav whitespace-nowrap underline underline-offset-4"
                >
                  View<span className="sr-only"> order {number}</span>
                </Link>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
