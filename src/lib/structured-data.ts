// schema.org structured data for product pages, so search engines can show
// price and availability. Pure; unit-tested in tests/structured-data.test.ts.
// Availability comes from the same `toStock` state shoppers see on the page.

import type { Product } from "@/lib/catalogue";
import type { Stock } from "@/lib/stock";

const AVAILABILITY: Record<Stock["status"], string> = {
  "in-stock": "https://schema.org/InStock",
  "low-stock": "https://schema.org/LimitedAvailability",
  "out-of-stock": "https://schema.org/OutOfStock",
};

export const schemaAvailability = (stock: Stock) => AVAILABILITY[stock.status];

/** A schema.org `Product` with one USD `Offer`. `origin` is the site's own. */
export function productJsonLd(product: Product, origin: string) {
  const url = new URL(`/products/${encodeURIComponent(product.slug)}`, origin)
    .href;
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description,
    sku: product.slug,
    url,
    image: product.images.map((image) => new URL(image.src, origin).href),
    offers: {
      "@type": "Offer",
      price: product.price.toFixed(2),
      priceCurrency: "USD",
      availability: schemaAvailability(product.stock),
      url,
    },
  };
}

/**
 * JSON for a `<script type="application/ld+json">`. Product text comes from
 * the database, so `<` is escaped: a name containing `</script>` can't close
 * the tag and inject markup.
 */
export const toJsonLdScript = (data: unknown) =>
  JSON.stringify(data).replace(/</g, "\\u003c");
