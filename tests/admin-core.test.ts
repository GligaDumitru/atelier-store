import { describe, expect, it } from "vitest";
import {
  centsToInput,
  dollarsToCents,
  parseId,
  parseProductForm,
  parseProductQuery,
  parseStockChange,
  parseStockFilter,
  parseWhole,
  toContainsPattern,
} from "@/lib/admin-core";

const form = (fields: Record<string, string | undefined>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) data.set(name, value);
  return data;
};

const validProduct = {
  name: "Woven Leather Tote",
  slug: "woven-leather-tote",
  price: "1,650.00",
  categoryId: "3",
  description: "A roomy tote.",
  details: "Calfskin\n\n  Made in Italy  \n",
  sizes: "S, M, M, L",
  tag: "New",
  imageSrc: "https://images.unsplash.com/photo-123?w=1400",
  imageAlt: "Tan tote on a chair",
  imageWidth: "1400",
  imageHeight: "1754",
};

describe("dollarsToCents", () => {
  it.each([
    ["1650", 165000],
    ["1650.5", 165050],
    ["1650.05", 165005],
    ["$12.99", 1299],
    [" 0.1 ", 10],
    ["1,650", 165000],
    ["1,650,000.25", 165000025],
  ])("%s is %i cents", (input, cents) => {
    expect(dollarsToCents(input)).toBe(cents);
  });

  it.each([
    "",
    "abc",
    "-5",
    "1e3",
    "12.345",
    "1,65",
    "12,",
    ".5",
    "1 650",
    "Infinity",
    "0x10",
  ])("rejects %j", (input) => {
    expect(dollarsToCents(input)).toBeNull();
  });
});

describe("centsToInput", () => {
  it("round-trips with dollarsToCents", () => {
    for (const cents of [1, 10, 99, 100, 1299, 165000, 165005, 99_999_999]) {
      expect(dollarsToCents(centsToInput(cents))).toBe(cents);
    }
    expect(centsToInput(165000)).toBe("1650");
    expect(centsToInput(1205)).toBe("12.05");
  });
});

describe("parseWhole and parseId", () => {
  it("accepts plain whole numbers in range only", () => {
    expect(parseWhole("40", 0, 100)).toBe(40);
    expect(parseWhole(" 0 ", 0, 100)).toBe(0);
    for (const bad of ["", "-1", "1.5", "1e2", "101", "abc"]) {
      expect(parseWhole(bad, 0, 100)).toBeNull();
    }
  });

  it("accepts positive ids only", () => {
    expect(parseId("12")).toBe(12);
    for (const bad of [
      "0",
      "012",
      "-1",
      "1.0",
      "",
      null,
      undefined,
      12,
      "9999999999",
    ]) {
      expect(parseId(bad)).toBeNull();
    }
  });
});

describe("parseProductForm", () => {
  it("normalizes a valid product", () => {
    const result = parseProductForm(form(validProduct), { withSlug: true });
    expect(result).toEqual({
      ok: true,
      value: {
        slug: "woven-leather-tote",
        name: "Woven Leather Tote",
        priceCents: 165000,
        categoryId: 3,
        description: "A roomy tote.",
        details: ["Calfskin", "Made in Italy"],
        sizes: ["S", "M", "L"],
        tag: "New",
        image: {
          src: "https://images.unsplash.com/photo-123?w=1400",
          alt: "Tan tote on a chair",
          width: 1400,
          height: 1754,
        },
      },
    });
  });

  it("turns empty sizes and tag into null", () => {
    const result = parseProductForm(
      form({ ...validProduct, sizes: " , ", tag: " " }),
      {
        withSlug: true,
      },
    );
    expect(result.ok && result.value.sizes).toBeNull();
    expect(result.ok && result.value.tag).toBeNull();
  });

  it("ignores the slug on edit, so a tampered form can't rename a product", () => {
    const result = parseProductForm(
      form({ ...validProduct, slug: "Bad Slug!" }),
      {
        withSlug: false,
      },
    );
    expect(result.ok && result.value.slug).toBe("");
  });

  it.each([
    ["name", { name: "  " }],
    ["name", { name: "x".repeat(121) }],
    ["slug", { slug: "" }],
    ["slug", { slug: "Woven Tote" }],
    ["slug", { slug: "tote--bag" }],
    ["slug", { slug: "-tote" }],
    ["price", { price: "0" }],
    ["price", { price: "-10" }],
    ["price", { price: "1000000" }],
    ["price", { price: "12.999" }],
    ["categoryId", { categoryId: "" }],
    ["categoryId", { categoryId: "1 OR 1=1" }],
    ["description", { description: "" }],
    [
      "details",
      { details: Array.from({ length: 13 }, (_, i) => `d${i}`).join("\n") },
    ],
    ["details", { details: "x".repeat(201) }],
    [
      "sizes",
      { sizes: Array.from({ length: 13 }, (_, i) => `s${i}`).join(",") },
    ],
    ["sizes", { sizes: "S|M" }],
    ["sizes", { sizes: "x".repeat(13) }],
    ["tag", { tag: "x".repeat(25) }],
    ["imageSrc", { imageSrc: "http://images.unsplash.com/photo-1" }],
    ["imageSrc", { imageSrc: "https://evil.example/photo.jpg" }],
    ["imageSrc", { imageSrc: "https://images.unsplash.com.evil.example/p" }],
    ["imageSrc", { imageSrc: "https://user:pw@images.unsplash.com/p" }],
    ["imageSrc", { imageSrc: "javascript:alert(1)" }],
    ["imageAlt", { imageAlt: "" }],
    ["imageWidth", { imageWidth: "0" }],
    ["imageHeight", { imageHeight: "10001" }],
  ])("rejects a bad %s", (field, override) => {
    const result = parseProductForm(form({ ...validProduct, ...override }), {
      withSlug: true,
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.errors)).toEqual([field]);
  });

  it("treats missing or non-string fields as empty", () => {
    const data = form(validProduct);
    data.set("name", new Blob(["x"]));
    const result = parseProductForm(data, { withSlug: true });
    expect(!result.ok && result.errors.name).toBeTruthy();
  });
});

describe("parseStockChange", () => {
  it("reads a count with the quantity the admin was looking at", () => {
    expect(
      parseStockChange(
        form({ mode: "set", amount: "40", expected: "12", note: " Count " }),
      ),
    ).toEqual({
      ok: true,
      value: {
        change: { mode: "set", quantity: 40, expected: 12 },
        note: "Count",
      },
    });
  });

  it.each([
    ["+10", 10],
    ["10", 10],
    ["-2", -2],
    ["\u22123", -3],
    ["100000", 100000],
  ])("reads the adjustment %j as %i", (amount, delta) => {
    expect(parseStockChange(form({ mode: "adjust", amount }))).toEqual({
      ok: true,
      value: { change: { mode: "adjust", delta }, note: null },
    });
  });

  it.each([
    { mode: "set", amount: "-1", expected: "0" },
    { mode: "set", amount: "100001", expected: "0" },
    { mode: "set", amount: "2.5", expected: "0" },
    { mode: "set", amount: "", expected: "0" },
    { mode: "set", amount: "5", expected: "" },
    { mode: "adjust", amount: "0" },
    { mode: "adjust", amount: "+0" },
    { mode: "adjust", amount: "1e3" },
    { mode: "adjust", amount: "+-3" },
    { mode: "adjust", amount: "100001" },
    { mode: "adjust", amount: "" },
    { mode: "delete", amount: "1" },
    { amount: "1" },
  ])("rejects %j", (fields) => {
    const result = parseStockChange(form(fields));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.amount).toBeTruthy();
  });

  it("bounds the note", () => {
    const result = parseStockChange(
      form({ mode: "adjust", amount: "+1", note: "x".repeat(201) }),
    );
    expect(!result.ok && result.errors.note).toBeTruthy();
  });
});

describe("parseStockFilter", () => {
  it("accepts known filters and falls back to all", () => {
    expect(parseStockFilter("sold-out")).toBe("sold-out");
    expect(parseStockFilter(["low", "x"])).toBe("low");
    expect(parseStockFilter("in-stock")).toBe("in-stock");
    for (const bad of [undefined, "", "LOW", "low ", "'; drop"]) {
      expect(parseStockFilter(bad)).toBe("all");
    }
  });
});

describe("product search", () => {
  it("trims and bounds ?q=", () => {
    expect(parseProductQuery("  tote ")).toBe("tote");
    expect(parseProductQuery(["bag", "x"])).toBe("bag");
    expect(parseProductQuery(undefined)).toBe("");
    expect(parseProductQuery("x".repeat(200))).toHaveLength(80);
  });

  it("escapes LIKE wildcards", () => {
    expect(toContainsPattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });
});
