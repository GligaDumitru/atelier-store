import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ProductTile } from "@/components/product-tile";
import { SearchForm, SearchFormFallback } from "@/components/search-form";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import {
  getNewArrivals,
  isSearchSort,
  searchProducts,
  searchSorts,
  toSearchTerms,
  type SearchSort,
} from "@/lib/catalogue";
import { searchSuggestions } from "@/lib/home-content";
import { MAX_SEARCH_QUERY } from "@/lib/search-limits";

export const metadata: Metadata = {
  title: "Search — Atelier Store",
  description: "Search the Atelier's pieces by name, category or material.",
  // Result pages are thin, near-duplicate listings; keep them out of indexes.
  robots: { index: false, follow: true },
};

type SearchParams = PageProps<"/search">["searchParams"];

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/** Builds a `/search` href, dropping defaults so URLs stay short. */
function searchHref(params: {
  q: string;
  sort?: SearchSort;
  department?: string;
}) {
  const search = new URLSearchParams({ q: params.q });
  if (params.sort && params.sort !== "relevance")
    search.set("sort", params.sort);
  if (params.department) search.set("department", params.department);
  return `/search?${search}`;
}

const pieces = (count: number) =>
  `${count} ${count === 1 ? "piece" : "pieces"}`;

function ResultsSkeleton() {
  return (
    <div aria-hidden="true">
      <div className="rule-strong h-4 pt-4" />
      <div className="product-grid mt-6">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="aspect-product bg-surface" />
        ))}
      </div>
    </div>
  );
}

function SuggestionList() {
  return (
    <ul className="flex flex-wrap gap-2">
      {searchSuggestions.map((suggestion) => (
        <li key={suggestion}>
          <Link
            href={searchHref({ q: suggestion })}
            className="inline-flex min-h-10 items-center border px-4 text-xs font-medium uppercase transition-colors hover:border-ink"
          >
            {suggestion}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Shown before anything is typed: quick starts, then what's new. */
async function SearchLanding() {
  const arrivals = await getNewArrivals(4);

  return (
    <>
      <div className="flex flex-col gap-4">
        <h2 className="eyebrow text-muted uppercase">Popular searches</h2>
        <SuggestionList />
      </div>

      {arrivals.length > 0 && (
        <section aria-labelledby="search-new-title" className="mt-12 md:mt-16">
          <div className="rule-strong flex items-baseline justify-between pt-4">
            <h2 id="search-new-title" className="heading-caps">
              New arrivals
            </h2>
            <Link href="/new" className="link text-xs">
              View all
            </Link>
          </div>
          <ul className="product-grid mt-6">
            {arrivals.map((product) => (
              <ProductTile key={product.slug} product={product} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

async function Results({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  // Both values become part of the search's cache key, so bound them.
  const query = (first(params.q) ?? "").trim().slice(0, MAX_SEARCH_QUERY);
  const requestedSort = first(params.sort);
  const sort: SearchSort = isSearchSort(requestedSort)
    ? requestedSort
    : "relevance";
  const rawDepartment = first(params.department);
  const department =
    rawDepartment && /^[a-z0-9-]{1,100}$/.test(rawDepartment)
      ? rawDepartment
      : undefined;

  if (toSearchTerms(query).length === 0) return <SearchLanding />;

  const { products, departments, matchCount } = await searchProducts(
    query,
    sort,
    department,
  );
  // An unknown department (stale link, edited URL) falls back to everything.
  const activeDepartment = departments.some((d) => d.slug === department)
    ? department
    : undefined;
  const total = departments.reduce((sum, d) => sum + d.count, 0);

  if (total === 0) {
    return (
      <div className="rule-strong flex flex-col items-start gap-6 pt-8">
        <div className="flex flex-col gap-2">
          <p className="text-sm" role="status">
            No results for <span className="font-medium">“{query}”</span>
          </p>
          <p className="max-w-md text-sm text-muted">
            Check the spelling, try a broader word like “leather” or “bag”, or
            start from one of these:
          </p>
        </div>
        <SuggestionList />
        <Link href="/new" className="btn btn-secondary">
          Shop new arrivals
        </Link>
      </div>
    );
  }

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        {departments.length > 1 ? (
          <nav aria-label="Filter by department">
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-xs font-medium uppercase">
              <li>
                <Link
                  href={searchHref({ q: query, sort })}
                  className="link-nav"
                  aria-current={activeDepartment ? undefined : "page"}
                  scroll={false}
                >
                  All <span className="font-normal">({total})</span>
                </Link>
              </li>
              {departments.map((facet) => (
                <li key={facet.slug}>
                  <Link
                    href={searchHref({
                      q: query,
                      sort,
                      department: facet.slug,
                    })}
                    className="link-nav"
                    aria-current={
                      facet.slug === activeDepartment ? "page" : undefined
                    }
                    scroll={false}
                  >
                    {facet.label}{" "}
                    <span className="font-normal">({facet.count})</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : (
          <span />
        )}

        <nav aria-label="Sort results">
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <li className="text-muted" aria-hidden="true">
              Sort:
            </li>
            {searchSorts.map((option) => (
              <li key={option.value}>
                <Link
                  href={searchHref({
                    q: query,
                    sort: option.value,
                    department: activeDepartment,
                  })}
                  className="link-nav"
                  aria-current={option.value === sort ? "page" : undefined}
                  aria-label={`Sort by ${option.label.toLowerCase()}`}
                  scroll={false}
                >
                  {option.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <p className="rule-strong pt-4 text-xs text-muted" role="status">
        {pieces(matchCount)} for <span className="text-ink">“{query}”</span>
        {products.length < matchCount &&
          `, showing the first ${products.length}`}
      </p>
      <ul className="product-grid mt-6">
        {products.map((product) => (
          <ProductTile key={product.slug} product={product} />
        ))}
      </ul>
    </>
  );
}

export default function SearchPage({ searchParams }: PageProps<"/search">) {
  // `searchParams` is only awaited inside the boundaries, so the header,
  // title and an inert search field form a static shell served instantly.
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
              Search
            </li>
          </ol>
        </nav>

        <section
          className="container pb-12 lg:pb-16"
          aria-labelledby="search-title"
        >
          <div className="flex flex-col gap-6 pt-4 pb-8 md:pt-8 md:pb-12">
            <h1 id="search-title" className="display font-display">
              Search
            </h1>
            <div className="max-w-2xl">
              <Suspense fallback={<SearchFormFallback />}>
                <SearchForm />
              </Suspense>
            </div>
          </div>

          <Suspense fallback={<ResultsSkeleton />}>
            <Results searchParams={searchParams} />
          </Suspense>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
