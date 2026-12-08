import Link from "next/link";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

/**
 * Header, breadcrumb and title for the account-area pages. Everything here is
 * static, so it prerenders into the shell; session-dependent content goes in
 * `children` behind a <Suspense> boundary.
 */
export function PageShell({
  title,
  eyebrow,
  children,
  narrow = false,
}: {
  title: string;
  eyebrow?: string;
  children: ReactNode;
  narrow?: boolean;
}) {
  const titleId = "page-title";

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
              {title}
            </li>
          </ol>
        </nav>

        <section
          className="container pb-12 lg:pb-16"
          aria-labelledby={titleId}
        >
          <div className={narrow ? "mx-auto max-w-md" : undefined}>
            <div className="flex flex-col gap-3 pt-4 pb-8 md:pt-8 md:pb-12">
              {eyebrow && (
                <p className="eyebrow uppercase text-muted">{eyebrow}</p>
              )}
              <h1 id={titleId} className="display font-display">
                {title}
              </h1>
            </div>
            {children}
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

/** Placeholder rows while session-dependent content streams in. */
export function ShellSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-6">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="h-control bg-surface" />
      ))}
    </div>
  );
}
