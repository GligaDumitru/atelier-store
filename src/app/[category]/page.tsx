import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ProductTile } from "@/components/product-tile";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import {
  getAllCategorySlugs,
  getCategory,
  getCategoryProducts,
} from "@/lib/catalogue";

type Params = PageProps<"/[category]">["params"];

export async function generateStaticParams() {
  const slugs = await getAllCategorySlugs();
  return slugs.map((category) => ({ category }));
}

export async function generateMetadata({
  params,
}: PageProps<"/[category]">): Promise<Metadata> {
  const { category: slug } = await params;
  const category = await getCategory(slug);
  if (!category) return { title: "Collection not found" };
  const label = category.parent
    ? `${category.label} — ${category.parent.label}`
    : category.label;
  return {
    title: `${label} — Atelier Store`,
    description: `Shop ${category.label.toLowerCase()} at the Atelier.`,
  };
}

/** Shown while the URL-specific render streams in. Mirrors the real layout. */
function CollectionSkeleton() {
  return (
    <div aria-hidden="true" className="container pt-4 pb-12 lg:pb-16">
      <div className="h-4 w-40 bg-surface" />
      <div className="flex flex-col gap-3 pt-8 pb-8 md:pb-12">
        <div className="h-3 w-24 bg-surface" />
        <div className="h-10 w-64 bg-surface" />
      </div>
      <div className="product-grid">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="aspect-product bg-surface" />
        ))}
      </div>
    </div>
  );
}

async function Collection({ params }: { params: Params }) {
  const { category: slug } = await params;
  const [category, products] = await Promise.all([
    getCategory(slug),
    getCategoryProducts(slug),
  ]);
  if (!category) notFound();

  // A leaf category lists its siblings too, so shoppers can move across the
  // department without going back up a level.
  const filters = category.departmentCategories;
  const allHref = category.parent?.href ?? `/${category.slug}`;
  const count = `${products.length} ${products.length === 1 ? "piece" : "pieces"}`;

  return (
    <>
      <nav aria-label="Breadcrumb" className="container py-4">
        <ol className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <li>
            <Link href="/" className="link-nav">
              Home
            </Link>
          </li>
          {category.parent && (
            <>
              <li aria-hidden="true">/</li>
              <li>
                <Link href={category.parent.href} className="link-nav">
                  {category.parent.label}
                </Link>
              </li>
            </>
          )}
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="text-ink">
            {category.label}
          </li>
        </ol>
      </nav>

      <section
        className="container pb-12 lg:pb-16"
        aria-labelledby="collection-title"
      >
        <div className="flex flex-col gap-3 pt-4 pb-8 md:pt-8 md:pb-12">
          {category.parent && (
            <p className="eyebrow text-muted uppercase">
              {category.parent.label}
            </p>
          )}
          <h1 id="collection-title" className="display font-display">
            {category.label}
          </h1>
        </div>

        {filters.length > 0 && (
          <nav aria-label="Categories" className="mb-6">
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-xs font-medium uppercase">
              <li>
                <Link
                  href={allHref}
                  className="link-nav"
                  aria-current={category.parent ? undefined : "page"}
                >
                  All
                </Link>
              </li>
              {filters.map((filter) => (
                <li key={filter.href}>
                  <Link
                    href={filter.href}
                    className="link-nav"
                    aria-current={
                      filter.href === `/${category.slug}` ? "page" : undefined
                    }
                  >
                    {filter.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}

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
              Nothing in this collection just yet. Check back soon.
            </p>
            <Link href="/new" className="btn btn-secondary">
              Shop new arrivals
            </Link>
          </div>
        )}
      </section>
    </>
  );
}

export default function CollectionPage({ params }: PageProps<"/[category]">) {
  // `params` is awaited inside the boundary so the shell stays URL-independent
  // and can be served instantly (Partial Prefetching is enabled).
  return (
    <>
      <SiteHeader />
      <main className="flex-1">
        <Suspense fallback={<CollectionSkeleton />}>
          <Collection params={params} />
        </Suspense>
      </main>
      <SiteFooter />
    </>
  );
}
