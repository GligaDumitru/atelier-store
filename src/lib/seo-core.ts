import type { MetadataRoute } from "next";

/**
 * Paths crawlers are told to stay out of: signed-in, per-shopper and admin
 * areas. Those pages also set `robots: noindex` themselves; this list keeps
 * crawlers from spending requests on them in the first place.
 */
export const DISALLOWED_PATHS = [
  "/admin",
  "/account",
  "/cart",
  "/checkout",
] as const;

/** Storefront pages that exist without any catalogue data. */
const STATIC_PATHS = ["/", "/new"] as const;

/**
 * Sitemap entries for the storefront: the home and new arrivals pages, every
 * category (departments included) and every product. Pure, so the shape is
 * tested without a database; slugs come from the cached catalogue.
 */
export function sitemapEntries(
  origin: string,
  categorySlugs: readonly string[],
  productSlugs: readonly string[],
): MetadataRoute.Sitemap {
  const url = (path: string) => new URL(path, origin).toString();
  return [
    ...STATIC_PATHS.map((path) => ({ url: url(path) })),
    ...categorySlugs.map((slug) => ({
      url: url(`/${encodeURIComponent(slug)}`),
    })),
    ...productSlugs.map((slug) => ({
      url: url(`/products/${encodeURIComponent(slug)}`),
    })),
  ];
}

/** robots.txt: crawl everything except the private areas, and find the sitemap. */
export function robotsRules(origin: string): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [...DISALLOWED_PATHS],
    },
    sitemap: new URL("/sitemap.xml", origin).toString(),
  };
}
