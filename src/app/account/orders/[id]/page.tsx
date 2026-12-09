import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { formatPrice } from "@/lib/catalogue";
import { isOrderId } from "@/lib/checkout-core";
import { getOrderForUser, orderStatusCopy } from "@/lib/orders";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Your order — Atelier Store",
  robots: { index: false, follow: false },
};

type Params = PageProps<"/account/orders/[id]">["params"];

const placedOn = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(date);

async function OrderDetails({ params }: { params: Params }) {
  const { id } = await params;
  // Checked here, not in a layout: layouts don't re-run on navigation.
  const user = await requireUser(`/account/orders/${id}`);
  if (!isOrderId(id)) notFound();

  // Status comes from our database only — set by Stripe-verified updates,
  // never by how the shopper arrived here.
  const order = await getOrderForUser(user.id, id);
  if (!order) notFound();

  const copy = orderStatusCopy[order.status];

  return (
    <div className="flex flex-col gap-8">
      <section className="rule-strong flex flex-col gap-2 pt-4" aria-labelledby="order-status">
        <h2 id="order-status" className="heading-caps">
          {copy.label}
        </h2>
        <p className="text-sm text-muted">{copy.detail}</p>
        <p className="text-xs text-muted">
          Order {order.id.slice(0, 8).toUpperCase()} · placed {placedOn(order.createdAt)}
        </p>
      </section>

      <section aria-labelledby="order-items">
        <h2 id="order-items" className="sr-only">
          Items
        </h2>
        <ul className="rule-strong">
          {order.lines.map((line) => (
            <li
              key={`${line.slug}|${line.size ?? ""}`}
              className="grid grid-cols-[1fr_auto] gap-4 border-b py-4 text-sm"
            >
              <div className="flex flex-col gap-1">
                <span className="font-medium">{line.name}</span>
                {line.size && <span className="text-xs text-muted">Size {line.size}</span>}
                <span className="text-xs text-muted">
                  {line.quantity} × {formatPrice(line.unitPrice)}
                </span>
              </div>
              <span className="font-medium tabular-nums">{formatPrice(line.lineTotal)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 grid grid-cols-[1fr_auto] gap-y-2 text-sm">
          <dt className="text-muted">Subtotal</dt>
          <dd className="tabular-nums">{formatPrice(order.subtotal)}</dd>
          <dt className="text-muted">Shipping</dt>
          <dd className="tabular-nums">
            {order.shipping === 0 ? "Free" : formatPrice(order.shipping)}
          </dd>
          <dt className="font-medium">Total</dt>
          <dd className="font-medium tabular-nums">{formatPrice(order.total)}</dd>
        </dl>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link href="/account" className="btn btn-secondary">
          Your account
        </Link>
        <Link href="/new" className="btn btn-primary">
          Continue shopping
        </Link>
      </div>
    </div>
  );
}

export default function OrderPage({ params }: PageProps<"/account/orders/[id]">) {
  return (
    <PageShell title="Your order" eyebrow="Account">
      <div className="max-w-2xl">
        <Suspense fallback={<ShellSkeleton rows={3} />}>
          <OrderDetails params={params} />
        </Suspense>
      </div>
    </PageShell>
  );
}
