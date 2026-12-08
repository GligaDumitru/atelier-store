import type { Metadata } from "next";
import { Suspense } from "react";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { requireAdmin } from "@/lib/session";
import { RefreshCatalogue } from "./refresh-catalogue";

export const metadata: Metadata = {
  title: "Admin — Atelier Store",
  robots: { index: false, follow: false },
};

async function AdminHome() {
  // Signed out → sign in; signed-in customer → 404. Every admin page, action
  // and route handler makes this call itself.
  const admin = await requireAdmin("/admin");

  return (
    <div className="flex flex-col gap-8">
      <p className="rule-strong pt-4 text-sm text-muted">
        Signed in as <span className="text-ink">{admin.email}</span>
      </p>
      <section aria-labelledby="catalogue-title" className="flex flex-col gap-4">
        <h2 id="catalogue-title" className="heading-caps">
          Catalogue
        </h2>
        <p className="max-w-md text-sm text-muted">
          Storefront pages cache catalogue reads for a few minutes. Refresh
          after changing products directly in the database.
        </p>
        <RefreshCatalogue />
      </section>
    </div>
  );
}

export default function AdminPage() {
  return (
    <PageShell title="Admin" eyebrow="Staff only">
      <div className="max-w-2xl">
        <Suspense fallback={<ShellSkeleton rows={2} />}>
          <AdminHome />
        </Suspense>
      </div>
    </PageShell>
  );
}
