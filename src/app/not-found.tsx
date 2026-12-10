import type { Metadata } from "next";
import Link from "next/link";
import { PageShell } from "@/components/page-shell";

export const metadata: Metadata = {
  title: "Page not found · Atelier Store",
};

/**
 * Every unmatched URL and every `notFound()` (unknown products and
 * categories, `requireAdmin` for a customer, someone else's order), inside
 * the site header and footer (spec 0003, AC-1).
 */
export default function NotFound() {
  return (
    <PageShell eyebrow="Page not found" title="We couldn't find that page">
      <div className="flex max-w-md flex-col gap-6">
        <p className="text-sm">
          The link may be old, or the item may no longer be in the collection.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href="/" className="btn btn-primary">
            Go home
          </Link>
          <Link href="/search" className="btn btn-secondary">
            Search
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
