import type { Metadata } from "next";
import { type ReactNode, Suspense } from "react";
import { AdminNav } from "@/components/admin/admin-nav";
import { ShellSkeleton } from "@/components/page-shell";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { requireAdmin } from "@/lib/session";

export const metadata: Metadata = {
  title: { template: "%s — Admin — Atelier Store", default: "Admin — Atelier Store" },
  robots: { index: false, follow: false },
};

/**
 * Shared frame for /admin/*. It renders the admin nav and the page only after
 * `requireAdmin` passes, so a customer gets a plain 404 without admin links.
 *
 * This is not the security boundary: layouts don't re-run on client
 * navigation, and Next renders page segments independently of the layout.
 * Every admin page and server action calls `requireAdmin` itself.
 */
export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <>
      <SiteHeader />
      <main className="flex-1">
        <div className="container py-8 lg:py-12">
          <Suspense fallback={<ShellSkeleton rows={3} />}>
            <AdminFrame>{children}</AdminFrame>
          </Suspense>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

async function AdminFrame({ children }: { children: ReactNode }) {
  // Session reads are per request (React `cache`), so this and the page's own
  // check share one lookup.
  await requireAdmin("/admin");

  return (
    <div className="grid gap-8 lg:grid-cols-[10rem_1fr] lg:gap-12">
      <AdminNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
