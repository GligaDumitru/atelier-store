import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ShellSkeleton } from "@/components/page-shell";
import { listAdminProducts } from "@/lib/admin";
import { parseProductQuery, PRODUCT_LIMITS } from "@/lib/admin-core";
import { formatPrice } from "@/lib/catalogue";
import { parseOrderPage } from "@/lib/orders-core";
import { requireAdmin } from "@/lib/session";
import { availabilityLabel } from "@/lib/stock";

export const metadata: Metadata = { title: "Products" };

const listHref = (q: string, page: number) => {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/products?${query}` : "/admin/products";
};

async function AdminProducts({ searchParams }: PageProps<"/admin/products">) {
  await requireAdmin("/admin/products");

  const params = await searchParams;
  const q = parseProductQuery(params.q);
  const page = parseOrderPage(params.page);
  const { products, hasMore } = await listAdminProducts({ q, page });

  return (
    <>
      <AdminHeader title="Products">
        <p>
          Prices and stock here are live; the storefront updates within moments
          of a save.
        </p>
      </AdminHeader>

      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <form
            action="/admin/products"
            role="search"
            className="flex items-end gap-3"
          >
            <div className="field w-64">
              <label htmlFor="product-search" className="field__label">
                Search by name or slug
              </label>
              <input
                id="product-search"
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
          <Link href="/admin/products/new" className="btn btn-primary">
            New product
          </Link>
        </div>

        {products.length === 0 ? (
          <p className="rule-strong pt-4 text-sm text-muted">
            {q ? `No products match “${q}”.` : "No products yet."}
          </p>
        ) : (
          <table className="rule-strong w-full text-left text-sm">
            <caption className="sr-only">
              Products{q ? ` matching “${q}”` : ""}, newest first
            </caption>
            <thead className="text-xs text-muted">
              <tr className="border-b">
                <th scope="col" className="py-3 pr-4 font-normal">
                  <span className="sr-only">Image</span>
                </th>
                <th scope="col" className="py-3 pr-4 font-normal">
                  Product
                </th>
                <th
                  scope="col"
                  className="hidden py-3 pr-4 font-normal md:table-cell"
                >
                  Category
                </th>
                <th scope="col" className="py-3 pr-4 text-right font-normal">
                  Price
                </th>
                <th scope="col" className="py-3 font-normal">
                  Availability
                </th>
              </tr>
            </thead>
            <tbody>
              {products.map((product) => (
                <tr key={product.id} className="border-b">
                  <td className="w-14 py-3 pr-4">
                    {product.thumbnail && (
                      <Image
                        src={product.thumbnail.src}
                        alt=""
                        width={40}
                        height={40}
                        className="aspect-product object-cover"
                      />
                    )}
                  </td>
                  <td className="py-3 pr-4">
                    <Link
                      href={`/admin/products/${product.id}`}
                      className="link-nav underline underline-offset-4"
                    >
                      {product.name}
                    </Link>
                    <p className="font-mono text-xs text-muted">
                      {product.slug}
                    </p>
                  </td>
                  <td className="hidden py-3 pr-4 text-muted md:table-cell">
                    {product.department ? `${product.department} / ` : ""}
                    {product.category}
                  </td>
                  <td className="py-3 pr-4 text-right tabular-nums">
                    {formatPrice(product.price)}
                  </td>
                  <td className="py-3">
                    <span className="tabular-nums">
                      {product.stockQuantity}
                    </span>{" "}
                    <span className="text-muted">
                      · {availabilityLabel(product.stockQuantity)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {(page > 1 || hasMore) && (
          <nav
            aria-label="Product pages"
            className="flex items-center gap-6 text-sm"
          >
            {page > 1 && (
              <Link href={listHref(q, page - 1)} className="link-nav">
                Previous
              </Link>
            )}
            <span className="text-muted">Page {page}</span>
            {hasMore && (
              <Link href={listHref(q, page + 1)} className="link-nav">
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
export default function AdminProductsPage(props: PageProps<"/admin/products">) {
  return (
    <Suspense fallback={<ShellSkeleton rows={4} />}>
      <AdminProducts {...props} />
    </Suspense>
  );
}
