import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ShellSkeleton } from "@/components/page-shell";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Products" };

async function AdminProductsContent() {
  await requireAdmin("/admin/products");

  return (
    <AdminHeader title="Products">
      <p>Product list, create and edit forms land here next.</p>
    </AdminHeader>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function AdminProducts() {
  return (
    <Suspense fallback={<ShellSkeleton rows={2} />}>
      <AdminProductsContent />
    </Suspense>
  );
}
