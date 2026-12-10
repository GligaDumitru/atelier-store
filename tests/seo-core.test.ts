import { describe, expect, it } from "vitest";
import { DISALLOWED_PATHS, robotsRules, sitemapEntries } from "@/lib/seo-core";

const origin = "https://shop.example";

describe("sitemapEntries", () => {
  it("lists home, new arrivals, every category and every product", () => {
    const urls = sitemapEntries(
      origin,
      ["women", "women-dresses"],
      ["linen-shirt", "wool-coat"],
    ).map((entry) => entry.url);

    expect(urls).toEqual([
      "https://shop.example/",
      "https://shop.example/new",
      "https://shop.example/women",
      "https://shop.example/women-dresses",
      "https://shop.example/products/linen-shirt",
      "https://shop.example/products/wool-coat",
    ]);
  });

  it("uses only the origin, whatever path the configured address carries", () => {
    const [home] = sitemapEntries("https://shop.example/base/", [], []);
    expect(home.url).toBe("https://shop.example/");
  });

  it("encodes a slug so it can't change the URL's path", () => {
    const urls = sitemapEntries(origin, ["a/b"], ["x?y"]).map((e) => e.url);
    expect(urls).toContain("https://shop.example/a%2Fb");
    expect(urls).toContain("https://shop.example/products/x%3Fy");
  });

  it("never lists a private area", () => {
    const urls = sitemapEntries(origin, ["women"], ["linen-shirt"]);
    for (const { url } of urls) {
      const { pathname } = new URL(url);
      for (const path of DISALLOWED_PATHS) {
        expect(pathname.startsWith(path)).toBe(false);
      }
    }
  });
});

describe("robotsRules", () => {
  it("disallows the private areas and points at the sitemap", () => {
    expect(robotsRules(origin)).toEqual({
      rules: {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/account", "/cart", "/checkout"],
      },
      sitemap: "https://shop.example/sitemap.xml",
    });
  });
});
