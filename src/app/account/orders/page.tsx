import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OrderList } from "@/components/order-list";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { listOrdersForUser } from "@/lib/orders";
import { ORDERS_PAGE_SIZE, parseOrderPage } from "@/lib/orders-core";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Order history — Atelier Store",
  robots: { index: false, follow: false },
};

type SearchParams = PageProps<"/account/orders">["searchParams"];

const pageHref = (page: number) =>
  page === 1 ? "/account/orders" : `/account/orders?page=${page}`;

async function OrderHistory({ searchParams }: { searchParams: SearchParams }) {
  const page = parseOrderPage((await searchParams).page);
  // Checked here, not in a layout: layouts don't re-run on navigation, and
  // src/proxy.ts only checks that a session cookie exists.
  const user = await requireUser(pageHref(page));

  // Scoped to the signed-in owner in SQL; never `use cache`d, so a status
  // change from the webhook shows on the next request.
  const { orders, hasMore } = await listOrdersForUser(user.id, {
    page,
    pageSize: ORDERS_PAGE_SIZE,
  });

  if (orders.length === 0 && page > 1) {
    return (
      <div className="flex flex-col gap-4">
        <p className="rule-strong pt-4 text-sm text-muted">
          There are no orders on this page.
        </p>
        <Link href="/account/orders" className="btn btn-secondary self-start">
          Back to your latest orders
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <OrderList orders={orders} caption={`Your orders, page ${page}`} />

      {(page > 1 || hasMore) && (
        <nav
          aria-label="Order history pages"
          className="flex items-center justify-between gap-4 text-sm"
        >
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className="btn btn-secondary">
              Newer orders
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted">Page {page}</span>
          {hasMore ? (
            <Link href={pageHref(page + 1)} className="btn btn-secondary">
              Older orders
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}

      <Link
        href="/account"
        className="link-nav self-start text-sm underline underline-offset-4"
      >
        Back to your account
      </Link>
    </div>
  );
}

export default function OrderHistoryPage({
  searchParams,
}: PageProps<"/account/orders">) {
  return (
    <PageShell title="Order history" eyebrow="Account">
      <div className="max-w-3xl">
        <Suspense fallback={<ShellSkeleton rows={4} />}>
          <OrderHistory searchParams={searchParams} />
        </Suspense>
      </div>
    </PageShell>
  );
}
