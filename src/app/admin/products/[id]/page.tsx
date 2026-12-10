import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ProductForm } from "@/components/admin/product-form";
import { StockForm } from "@/components/admin/stock-form";
import { StockHistory } from "@/components/admin/stock-history";
import { ShellSkeleton } from "@/components/page-shell";
import {
  getAdminProduct,
  listCategoryOptions,
  listStockMovements,
} from "@/lib/admin";
import { centsToInput, parseId } from "@/lib/admin-core";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Edit product" };

async function EditProduct({
  params,
  searchParams,
}: PageProps<"/admin/products/[id]">) {
  const { id: rawId } = await params;
  await requireAdmin(`/admin/products/${encodeURIComponent(rawId)}`);

  const id = parseId(rawId);
  if (id === null) notFound();
  const [product, categories, movements, query] = await Promise.all([
    getAdminProduct(id),
    listCategoryOptions(),
    listStockMovements(id),
    searchParams,
  ]);
  if (!product) notFound();

  const initial = {
    name: product.name,
    slug: product.slug,
    price: centsToInput(product.priceCents),
    categoryId: String(product.categoryId),
    description: product.description,
    details: product.details.join("\n"),
    sizes: product.sizes?.join(", ") ?? "",
    tag: product.tag ?? "",
    imageSrc: product.image?.src ?? "",
    imageAlt: product.image?.alt ?? "",
    imageWidth: product.image ? String(product.image.width) : "",
    imageHeight: product.image ? String(product.image.height) : "",
  };

  return (
    <>
      <AdminHeader title={product.name}>
        {query.created === "1" && (
          <p role="status" className="text-ink">
            Product created. Set its stock below to make it available.
          </p>
        )}
        <p>
          <Link href={`/products/${product.slug}`} className="link">
            View in store
          </Link>
        </p>
      </AdminHeader>
      <div className="flex max-w-2xl flex-col gap-12">
        <section
          aria-labelledby="stock-title"
          className="rule-strong flex flex-col gap-4 pt-6"
        >
          <h2 id="stock-title" className="heading-caps">
            Availability
          </h2>
          <StockForm
            productId={product.id}
            productName={product.name}
            quantity={product.stockQuantity}
            from={`/admin/products/${product.id}`}
          />
          <StockHistory movements={movements} />
        </section>
        <section aria-label="Product details" className="rule-strong pt-6">
          <ProductForm
            mode="edit"
            productId={product.id}
            slug={product.slug}
            version={product.version}
            categories={categories}
            initial={initial}
          />
        </section>
        <Link href="/admin/products" className="link-nav text-sm">
          Back to products
        </Link>
      </div>
    </>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function EditProductPage(
  props: PageProps<"/admin/products/[id]">,
) {
  return (
    <Suspense fallback={<ShellSkeleton rows={6} />}>
      <EditProduct {...props} />
    </Suspense>
  );
}
