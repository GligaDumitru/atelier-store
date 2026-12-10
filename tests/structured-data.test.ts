import { describe, expect, it } from "vitest";
import type { Product } from "@/lib/catalogue";
import { toStock } from "@/lib/stock";
import {
  productJsonLd,
  schemaAvailability,
  toJsonLdScript,
} from "@/lib/structured-data";

const product = (overrides: Partial<Product> = {}): Product => ({
  slug: "woven-leather-tote",
  name: "Woven Leather Tote",
  price: 1650,
  category: {
    label: "Bags",
    department: { label: "Accessories", href: "/accessories" },
  },
  images: [
    {
      src: "https://images.unsplash.com/photo-1?w=1400",
      alt: "Tote",
      width: 1400,
      height: 1754,
    },
  ],
  description: "A roomy tote.",
  details: [],
  stock: toStock(20),
  ...overrides,
});

const ORIGIN = "https://shop.example";

describe("schemaAvailability", () => {
  it.each([
    [20, "https://schema.org/InStock"],
    [3, "https://schema.org/LimitedAvailability"],
    [0, "https://schema.org/OutOfStock"],
  ])("%i units is %s", (quantity, availability) => {
    expect(schemaAvailability(toStock(quantity))).toBe(availability);
  });
});

describe("productJsonLd", () => {
  it("describes the product with one USD offer and absolute URLs", () => {
    expect(productJsonLd(product(), ORIGIN)).toEqual({
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Woven Leather Tote",
      description: "A roomy tote.",
      sku: "woven-leather-tote",
      url: "https://shop.example/products/woven-leather-tote",
      image: ["https://images.unsplash.com/photo-1?w=1400"],
      offers: {
        "@type": "Offer",
        price: "1650.00",
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
        url: "https://shop.example/products/woven-leather-tote",
      },
    });
  });

  it("formats fractional prices and follows the stock state", () => {
    const data = productJsonLd(
      product({ price: 89.5, stock: toStock(0) }),
      ORIGIN,
    );
    expect(data.offers.price).toBe("89.50");
    expect(data.offers.availability).toBe("https://schema.org/OutOfStock");
  });

  it("makes relative image paths absolute on our own origin", () => {
    const data = productJsonLd(
      product({
        images: [{ src: "/img/tote.jpg", alt: "", width: 1, height: 1 }],
      }),
      ORIGIN,
    );
    expect(data.image).toEqual(["https://shop.example/img/tote.jpg"]);
  });
});

describe("toJsonLdScript", () => {
  it("can't be broken out of by product text", () => {
    const json = toJsonLdScript(
      productJsonLd(
        product({ name: "</script><script>alert(1)</script>" }),
        ORIGIN,
      ),
    );
    expect(json).not.toContain("<");
    expect(JSON.parse(json).name).toBe("</script><script>alert(1)</script>");
  });
});
