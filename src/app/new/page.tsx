import type { Metadata } from "next";
import Link from "next/link";
import { ProductTile } from "@/components/product-tile";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { getNewArrivals } from "@/lib/catalogue";

export const metadata: Metadata = {
  title: "New Arrivals — Atelier Store",
  description: "The latest pieces to arrive at the Atelier, newest first.",
};

export default async function NewArrivalsPage() {
  const products = await getNewArrivals();
  const count = `${products.length} ${products.length === 1 ? "piece" : "pieces"}`;

  return (
    <>
      <SiteHeader />
      <main className="flex-1">
        <nav aria-label="Breadcrumb" className="container py-4">
          <ol className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <li>
              <Link href="/" className="link-nav">
                Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink">
              New In
            </li>
          </ol>
        </nav>

        <section
          className="container pb-12 lg:pb-16"
          aria-labelledby="new-title"
        >
          <div className="flex flex-col gap-3 pt-4 pb-8 md:pt-8 md:pb-12">
            <p className="eyebrow text-muted uppercase">Just in</p>
            <h1 id="new-title" className="display font-display">
              New Arrivals
            </h1>
            <p className="max-w-md text-sm text-muted">
              The latest pieces from the Atelier, newest first.
            </p>
          </div>

          {products.length > 0 ? (
            <>
              <p className="rule-strong pt-4 text-xs text-muted">{count}</p>
              <ul className="product-grid mt-6">
                {products.map((product) => (
                  <ProductTile key={product.slug} product={product} />
                ))}
              </ul>
            </>
          ) : (
            <div className="rule-strong flex flex-col items-start gap-4 pt-8">
              <p className="text-sm text-muted">
                Nothing new just yet. Check back soon.
              </p>
              <Link href="/" className="btn btn-secondary">
                Back to the homepage
              </Link>
            </div>
          )}
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
