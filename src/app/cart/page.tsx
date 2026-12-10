import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { CartLineControls } from "@/components/cart-line-controls";
import { CheckoutButton } from "@/components/checkout-button";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { getCart } from "@/lib/cart";
import { formatPrice } from "@/lib/catalogue";

export const metadata: Metadata = {
  title: "Your bag — Atelier Store",
  robots: { index: false, follow: false },
};

async function CartContents({
  searchParams,
}: {
  searchParams: PageProps<"/cart">["searchParams"];
}) {
  const { checkout } = await searchParams;
  // Fresh read: current prices and stock, never the cookie's say-so.
  const { lines, itemCount, subtotal, notices } = await getCart();

  return (
    <>
      {checkout === "cancelled" && (
        // Arrives with the page, so it is plain content: a live region
        // inserted together with its text would not be announced anyway.
        <p className="mb-6 border border-ink px-4 py-3 text-sm">
          Checkout cancelled — no payment was taken. Your bag is as you left it.
        </p>
      )}
      {notices.length > 0 && (
        <ul
          role="status"
          className="mb-6 flex flex-col gap-1 border border-ink px-4 py-3 text-sm"
        >
          {notices.map((notice, index) => (
            // Two missing products produce the same text, so key by position.
            <li key={index}>{notice}</li>
          ))}
        </ul>
      )}

      {lines.length === 0 ? (
        <div className="rule-strong flex flex-col items-start gap-4 pt-8">
          <p className="text-sm text-muted">Your bag is empty.</p>
          <div className="flex flex-wrap gap-3">
            <Link href="/new" className="btn btn-primary">
              Shop new arrivals
            </Link>
            <Link href="/search" className="btn btn-secondary">
              Search
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid items-start gap-12 lg:grid-cols-[1fr_22rem] lg:gap-16">
          <section aria-labelledby="bag-items-title">
            <h2 id="bag-items-title" className="sr-only">
              Items
            </h2>
            <ul className="rule-strong">
              {lines.map((line) => (
                <li
                  key={line.key}
                  className="grid grid-cols-[6rem_1fr] gap-4 border-b py-6 sm:grid-cols-[8rem_1fr_auto]"
                >
                  <Link
                    href={`/products/${line.slug}`}
                    className="relative block aspect-product bg-surface"
                    tabIndex={-1}
                    aria-hidden="true"
                  >
                    {line.image && (
                      <Image
                        src={line.image.src}
                        alt=""
                        fill
                        sizes="8rem"
                        className="object-cover"
                      />
                    )}
                  </Link>

                  <div className="flex flex-col gap-1 text-sm">
                    <Link
                      href={`/products/${line.slug}`}
                      className="font-medium hover:text-muted"
                    >
                      {line.name}
                    </Link>
                    {line.size && (
                      <p className="text-xs text-muted">Size {line.size}</p>
                    )}
                    <p className="text-xs text-muted">
                      {formatPrice(line.unitPrice)} each
                    </p>
                    <div className="mt-3">
                      <CartLineControls
                        lineKey={line.key}
                        // Two sizes of one product are separate lines, so
                        // the size goes into every control's accessible name.
                        name={
                          line.size
                            ? `${line.name}, size ${line.size}`
                            : line.name
                        }
                        quantity={line.quantity}
                        maxQuantity={line.maxQuantity}
                      />
                    </div>
                  </div>

                  <p className="col-start-2 text-sm font-medium tabular-nums sm:col-start-3 sm:text-right">
                    {formatPrice(line.lineTotal)}
                  </p>
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="summary-title"
            className="rule-strong flex flex-col gap-4 pt-4 lg:sticky lg:top-[calc(var(--spacing-header)+2rem)]"
          >
            <h2 id="summary-title" className="heading-caps">
              Summary
            </h2>
            {/* Live, so removing a line (whose own status region goes with
                it) still announces the new subtotal. */}
            <dl
              className="grid grid-cols-[1fr_auto] gap-y-2 text-sm"
              aria-live="polite"
              aria-atomic="true"
            >
              <dt className="text-muted">
                Subtotal ({itemCount} {itemCount === 1 ? "item" : "items"})
              </dt>
              <dd className="font-medium tabular-nums" data-testid="subtotal">
                {formatPrice(subtotal)}
              </dd>
            </dl>
            <p className="text-xs text-muted">
              Free shipping. Sign in to pay securely with Stripe.
            </p>
            <CheckoutButton />
          </section>
        </div>
      )}
    </>
  );
}

export default function CartPage({ searchParams }: PageProps<"/cart">) {
  return (
    <PageShell title="Your bag" eyebrow="Bag">
      <Suspense fallback={<ShellSkeleton rows={3} />}>
        <CartContents searchParams={searchParams} />
      </Suspense>
    </PageShell>
  );
}
