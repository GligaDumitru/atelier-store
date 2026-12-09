import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ShellSkeleton } from "@/components/page-shell";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = { title: "Categories" };

async function AdminCategoriesContent() {
  await requireAdmin("/admin/categories");

  return (
    <AdminHeader title="Categories">
      <p>Department and category management lands here next.</p>
    </AdminHeader>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function AdminCategories() {
  return (
    <Suspense fallback={<ShellSkeleton rows={2} />}>
      <AdminCategoriesContent />
    </Suspense>
  );
}
