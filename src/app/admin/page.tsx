import Link from "next/link";
import { Suspense } from "react";
import { AdminHeader } from "@/components/admin/admin-header";
import { ShellSkeleton } from "@/components/page-shell";
import { adminSections } from "@/lib/admin-nav";
import { requireAdmin } from "@/lib/session";
import { RefreshCatalogue } from "./refresh-catalogue";

async function AdminOverview() {
  // Signed out → sign in; signed-in customer → 404. Every admin page, action
  // and route handler makes this call itself; the layout's check only hides
  // the admin chrome.
  const admin = await requireAdmin("/admin");

  return (
    <>
      <AdminHeader title="Overview">
        Signed in as <span className="text-ink">{admin.email}</span>
      </AdminHeader>
      <div className="flex flex-col gap-12">
        <ul className="rule-strong grid gap-6 pt-6 sm:grid-cols-2">
          {adminSections
            .filter((section) => section.href !== "/admin")
            .map((section) => (
              <li key={section.href} className="flex flex-col gap-1">
                <Link href={section.href} className="link-nav heading-caps">
                  {section.label}
                </Link>
                <p className="text-sm text-muted">{section.description}</p>
              </li>
            ))}
        </ul>
        <section
          aria-labelledby="catalogue-title"
          className="flex flex-col gap-4"
        >
          <h2 id="catalogue-title" className="heading-caps">
            Catalogue cache
          </h2>
          <p className="max-w-md text-sm text-muted">
            Storefront pages cache catalogue reads for a few minutes. Refresh
            after changing products directly in the database.
          </p>
          <RefreshCatalogue />
        </section>
      </div>
    </>
  );
}

// Client navigations between admin sections only re-render below the shared
// admin layout, so each page needs its own Suspense around the session read.
export default function AdminOverviewPage() {
  return (
    <Suspense fallback={<ShellSkeleton rows={3} />}>
      <AdminOverview />
    </Suspense>
  );
}
