import type { MetadataRoute } from "next";
import { appOrigin } from "@/lib/origin";
import { robotsRules } from "@/lib/seo-core";

/** /robots.txt: keeps crawlers out of private areas and points at the sitemap. */
export default function robots(): MetadataRoute.Robots {
  return robotsRules(appOrigin());
}
