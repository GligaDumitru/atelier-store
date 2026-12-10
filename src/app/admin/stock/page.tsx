import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { StockForm } from "@/components/admin/stock-form";
import { ShellSkeleton } from "@/components/page-shell";
import { listStock } from "@/lib/admin";
import {
  parseProductQuery,
  parseStockFilter,
  PRODUCT_LIMITS,
  type StockFilter,
} from "@/lib/admin-core";
import { parseOrderPage } from "@/lib/orders-core";
import { requireAdmin } from "@/lib/session";
import { availabilityLabel, LOW_STOCK_AT } from "@/lib/stock";

export const metadata: Metadata = { title: "Stock" };

const filters: { value: StockFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "sold-out", label: "Out of stock" },
  { value: "low", label: `Low (1–${LOW_STOCK_AT})` },
  { value: "in-stock", label: "In stock" },
];

const stockHref = (filter: StockFilter, q: string, page = 1) => {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("stock", filter);
  if (q) params.set("q", q);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/stock?${query}` : "/admin/stock";
};

async function AdminStock({ searchParams }: PageProps<"/admin/stock">) {
  await requireAdmin("/admin/stock");

  const params = await searchParams;
  const filter = parseStockFilter(params.stock);
  const q = parseProductQuery(params.q);
  const page = parseOrderPage(params.page);
  const { rows, hasMore } = await listStock({ q, filter, page });
  const filterLabel =
    filters.find((option) => option.value === filter)?.label ?? "All";

  return (
    <>
      <AdminHeader title="Stock">
        <p>
          <strong className="font-medium text-ink">On hand</strong> is what
          shoppers can buy now.{" "}
          <strong className="font-medium text-ink">Reserved</strong> is held by
          open checkouts and orders under review, and already taken out of on
          hand; a checkout&apos;s units come back if it ends without payment.
          Lowest stock first.
        </p>
      </AdminHeader>

      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <nav aria-label="Filter by availability">
            <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {filters.map((option) => (
                <li key={option.value}>
                  <Link
                    href={stockHref(option.value, q)}
                    aria-current={option.value === filter ? "page" : undefined}
                    className="link-nav"
                  >
                    {option.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <form
            action="/admin/stock"
            role="search"
            className="flex items-end gap-3"
          >
            {filter !== "all" && (
              <input type="hidden" name="stock" value={filter} />
            )}
            <div className="field w-56">
              <label htmlFor="stock-search" className="field__label">
                Search by name or slug
              </label>
              <input
                id="stock-search"
                name="q"
                type="search"
                defaultValue={q}
                maxLength={PRODUCT_LIMITS.query}
                className="field__input"
              />
            </div>
            <button type="submit" className="btn btn-secondary">
              Search
            </button>
          </form>
        </div>

        {rows.length === 0 ? (
          <p className="rule-strong pt-4 text-sm text-muted">
            No products{" "}
            {filter === "all" ? "" : `that are ${filterLabel.toLowerCase()} `}
            {q ? `match “${q}”.` : "to show."}
          </p>
        ) : (
          <table className="rule-strong w-full text-left text-sm">
            <caption className="sr-only">
              Stock
              {filter === "all" ? "" : `, ${filterLabel.toLowerCase()} only`}
              {q ? `, matching “${q}”` : ""}, lowest first
            </caption>
            <thead className="text-xs text-muted">
              <tr className="border-b">
                <th scope="col" className="py-3 pr-4 font-normal">
                  Product
                </th>
                <th scope="col" className="py-3 pr-4 text-right font-normal">
                  On hand
                </th>
                <th scope="col" className="py-3 pr-4 text-right font-normal">
                  Reserved
                </th>
                <th scope="col" className="py-3 font-normal">
                  Change stock
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b align-top">
                  <td className="py-3 pr-4">
                    <Link
                      href={`/admin/products/${row.id}`}
                      className="link-nav underline underline-offset-4"
                    >
                      {row.name}
                    </Link>
                    <p className="font-mono text-xs text-muted">{row.slug}</p>
                  </td>
                  <td className="py-3 pr-4 text-right whitespace-nowrap">
                    <span className="tabular-nums">{row.onHand}</span>
                    <p className="text-xs text-muted">
                      {availabilityLabel(row.onHand)}
                    </p>
                  </td>
                  <td className="py-3 pr-4 text-right whitespace-nowrap">
                    <span className="tabular-nums">{row.reserved}</span>
                    {row.reservedOverdue > 0 && (
                      <p className="text-xs text-danger">
                        {row.reservedOverdue} past expiry
                      </p>
                    )}
                    {row.reservedUnderReview > 0 && (
                      <p className="text-xs text-danger">
                        {row.reservedUnderReview} under review
                      </p>
                    )}
                  </td>
                  <td className="py-3">
                    <StockForm
                      compact
                      productId={row.id}
                      productName={row.name}
                      quantity={row.onHand}
                      from="/admin/stock"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {rows.some((row) => row.reservedOverdue > 0) && (
          <p className="max-w-2xl text-xs text-muted">
            “Past expiry” units belong to unpaid checkouts whose Stripe session
            has expired but that haven&apos;t been closed yet, usually because
            the expiry webhook hasn&apos;t arrived. They return to on hand when
            the order is closed; don&apos;t add them back by hand.
          </p>
        )}

        {rows.some((row) => row.reservedUnderReview > 0) && (
          <p className="max-w-2xl text-xs text-muted">
            “Under review” units belong to orders flagged because Stripe&apos;s
            payment didn&apos;t match the order, or arrived after the order had
            ended. Payment may have been taken, so they stay held until someone
            checks the order in Stripe and either ships or refunds it. The
            server log and Sentry list them under the event
            “order.needs_review”.
          </p>
        )}

        {(page > 1 || hasMore) && (
          <nav
            aria-label="Stock pages"
            className="flex items-center gap-6 text-sm"
          >
            {page > 1 && (
              <Link href={stockHref(filter, q, page - 1)} className="link-nav">
                Previous
              </Link>
            )}
            <span className="text-muted">Page {page}</span>
            {hasMore && (
              <Link href={stockHref(filter, q, page + 1)} className="link-nav">
                Next
              </Link>
            )}
          </nav>
        )}
      </div>
    </>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function AdminStockPage(props: PageProps<"/admin/stock">) {
  return (
    <Suspense fallback={<ShellSkeleton rows={4} />}>
      <AdminStock {...props} />
    </Suspense>
  );
}
