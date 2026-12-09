import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ShellSkeleton } from "@/components/page-shell";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Orders" };

async function AdminOrdersContent() {
  await requireAdmin("/admin/orders");

  return (
    <AdminHeader title="Orders">
      <p>The all-orders list and order details land here next.</p>
    </AdminHeader>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function AdminOrders() {
  return (
    <Suspense fallback={<ShellSkeleton rows={2} />}>
      <AdminOrdersContent />
    </Suspense>
  );
}
