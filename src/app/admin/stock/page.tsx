import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ShellSkeleton } from "@/components/page-shell";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Stock" };

async function AdminStockContent() {
  await requireAdmin("/admin/stock");

  return (
    <AdminHeader title="Stock">
      <p>Stock levels and updates land here next.</p>
    </AdminHeader>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function AdminStock() {
  return (
    <Suspense fallback={<ShellSkeleton rows={2} />}>
      <AdminStockContent />
    </Suspense>
  );
}
