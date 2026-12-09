import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ProductForm } from "@/components/admin/product-form";
import { ShellSkeleton } from "@/components/page-shell";
import { listCategoryOptions } from "@/lib/admin";
import { productFields } from "@/lib/admin-core";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "New product" };

const empty = Object.fromEntries(productFields.map((field) => [field, ""])) as Record<
  (typeof productFields)[number],
  string
>;

async function NewProduct() {
  await requireAdmin("/admin/products/new");
  const categories = await listCategoryOptions();

  return (
    <>
      <AdminHeader title="New product">
        <p>
          New products start with no stock, so they show as out of stock until you set a
          quantity on the next page.
        </p>
      </AdminHeader>
      <div className="flex max-w-2xl flex-col gap-8">
        <ProductForm mode="create" categories={categories} initial={empty} />
        <Link href="/admin/products" className="link-nav text-sm">
          Back to products
        </Link>
      </div>
    </>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function NewProductPage() {
  return (
    <Suspense fallback={<ShellSkeleton rows={6} />}>
      <NewProduct />
    </Suspense>
  );
}
