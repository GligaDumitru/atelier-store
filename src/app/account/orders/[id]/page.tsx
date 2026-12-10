import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { LiveStatus } from "@/components/live-status";
import { OrderStatusRefresh } from "@/components/order-status-refresh";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { formatPrice } from "@/lib/catalogue";
import { requireOwnOrder } from "@/lib/order-access";
import { orderStatusCopy, type OrderLine } from "@/lib/orders";
import {
  addressLines,
  orderNumber,
  orderProgress,
  type ProgressStep,
} from "@/lib/orders-core";

export const metadata: Metadata = {
  title: "Your order — Atelier Store",
  robots: { index: false, follow: false },
};

type Params = PageProps<"/account/orders/[id]">["params"];

const longDate = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(date);

/** Spoken before each progress step, since its state is only shown visually. */
const stepPrefix: Record<ProgressStep["state"], string> = {
  done: "Completed: ",
  current: "In progress: ",
  upcoming: "Not reached: ",
};

const units = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;

function Progress({ status }: { status: Parameters<typeof orderProgress>[0] }) {
  const { steps, outcome } = orderProgress(status);

  return (
    <ol
      className="grid gap-2 text-xs sm:grid-cols-3"
      aria-label="Order progress"
    >
      {steps.map((step) => (
        <li
          key={step.label}
          aria-current={step.state === "current" ? "step" : undefined}
          className={`border-t-2 pt-2 ${
            step.state === "upcoming" ? "border-line text-muted" : "border-ink"
          } ${step.state === "current" ? "font-medium" : ""}`}
        >
          <span className="sr-only">{stepPrefix[step.state]}</span>
          {step.label}
        </li>
      ))}
      {outcome && (
        <li className="border-t-2 border-danger pt-2 font-medium text-danger sm:col-span-3">
          <span className="sr-only">Outcome: </span>
          {outcome}
        </li>
      )}
    </ol>
  );
}

function LineItem({ line }: { line: OrderLine }) {
  const name = line.productSlug ? (
    <Link
      href={`/products/${line.productSlug}`}
      className="font-medium hover:text-muted"
    >
      {line.name}
    </Link>
  ) : (
    <span className="font-medium">{line.name}</span>
  );

  return (
    <li className="grid grid-cols-[4rem_1fr_auto] gap-4 border-b py-4 text-sm">
      <div className="aspect-product w-16 bg-surface">
        {line.image && (
          <Image
            src={line.image.src}
            alt=""
            width={64}
            height={64}
            sizes="64px"
            className="h-full w-full object-cover"
          />
        )}
      </div>
      <div className="flex flex-col gap-1">
        {name}
        {line.size && (
          <span className="text-xs text-muted">Size {line.size}</span>
        )}
        <span className="text-xs text-muted">
          Qty {line.quantity} × {formatPrice(line.unitPrice)}
        </span>
      </div>
      <span className="font-medium tabular-nums">
        {formatPrice(line.lineTotal)}
      </span>
    </li>
  );
}

async function OrderDetails({ params }: { params: Params }) {
  const { id } = await params;
  // Session, id format and ownership are all checked here, per request: a
  // layout wouldn't re-run on navigation, and the proxy only checks that a
  // cookie exists. Someone else's order 404s.
  const order = await requireOwnOrder(id);

  // Status comes from our database only — set by Stripe-verified updates,
  // never by how the shopper arrived here.
  const copy = orderStatusCopy[order.status];
  const itemCount = order.lines.reduce((sum, line) => sum + line.quantity, 0);

  return (
    <div className="flex flex-col gap-8">
      <section
        className="rule-strong flex flex-col gap-4 pt-4"
        aria-labelledby="order-status"
      >
        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted">
            Order {orderNumber(order.id)} · placed{" "}
            <time dateTime={order.createdAt.toISOString()}>
              {longDate(order.createdAt)}
            </time>
          </p>
          <h2 id="order-status" className="heading-caps">
            Status
          </h2>
          <LiveStatus message={copy.label} at={0} className="text-lg" />
          <p className="text-sm text-muted">{copy.detail}</p>
        </div>
        <Progress status={order.status} />
        {order.status === "processing" && <OrderStatusRefresh />}
      </section>

      <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted">Payment</dt>
        <dd>
          {order.paidAt ? (
            <>
              Paid on{" "}
              <time dateTime={order.paidAt.toISOString()}>
                {longDate(order.paidAt)}
              </time>
            </>
          ) : (
            copy.label
          )}
        </dd>
        {order.shippingAddress && (
          <>
            <dt className="text-muted">Shipping to</dt>
            <dd>
              <address className="not-italic">
                {addressLines(order.shippingAddress).map((line, index) => (
                  <span key={index} className="block">
                    {line}
                  </span>
                ))}
              </address>
            </dd>
          </>
        )}
      </dl>

      <section aria-labelledby="order-items" className="flex flex-col gap-3">
        <h2 id="order-items" className="heading-caps">
          Items{" "}
          <span className="font-normal text-muted">({units(itemCount)})</span>
        </h2>
        <ul className="rule-strong">
          {order.lines.map((line) => (
            <LineItem key={`${line.slug}|${line.size ?? ""}`} line={line} />
          ))}
        </ul>
        <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
          <dt className="text-muted">Subtotal</dt>
          <dd className="tabular-nums">{formatPrice(order.subtotal)}</dd>
          <dt className="text-muted">Shipping</dt>
          <dd className="tabular-nums">
            {order.shipping === 0 ? "Free" : formatPrice(order.shipping)}
          </dd>
          <dt className="rule-strong pt-2 font-medium">Total</dt>
          <dd className="rule-strong pt-2 font-medium tabular-nums">
            {formatPrice(order.total)}
          </dd>
        </dl>
        <p className="text-xs text-muted">
          Prices are what you were charged at checkout; later price changes
          don&apos;t affect this order.
        </p>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link href="/account/orders" className="btn btn-secondary">
          Order history
        </Link>
        <Link href="/new" className="btn btn-primary">
          Continue shopping
        </Link>
      </div>
    </div>
  );
}

export default function OrderPage({
  params,
}: PageProps<"/account/orders/[id]">) {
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
