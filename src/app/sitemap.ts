import type { MetadataRoute } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { getAllCategorySlugs, getAllProductSlugs } from "@/lib/catalogue";
import { appOrigin } from "@/lib/origin";
import { sitemapEntries } from "@/lib/seo-core";

/**
 * /sitemap.xml from the cached catalogue. Cached with the same lifetime and
 * tags as the catalogue reads, so admin product and category writes (which
 * invalidate `products` / `categories`) refresh it too.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  "use cache";
  cacheLife("minutes");
  cacheTag("products", "categories");

  const [categorySlugs, productSlugs] = await Promise.all([
    getAllCategorySlugs(),
    getAllProductSlugs(),
  ]);
  return sitemapEntries(appOrigin(), categorySlugs, productSlugs);
}
