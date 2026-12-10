import { describe, expect, it } from "vitest";
import {
  applyAdd,
  applyRemove,
  applySetQuantity,
  cartContains,
  lineKey,
  MAX_KEY_LENGTH,
  MAX_LINES,
  MAX_PER_LINE,
  parseCart,
  prepareForChange,
  reconcile,
  removePurchased,
  serializeCart,
  type Cart,
  type CartProduct,
} from "@/lib/cart-core";

const product = (over: Partial<CartProduct> = {}): CartProduct => ({
  slug: "woven-leather-tote",
  name: "Woven Leather Tote",
  priceCents: 165000,
  stockQuantity: 20,
  sizes: null,
  ...over,
});
const bag = product({
  slug: "top-handle-bag",
  name: "Top-Handle Bag",
  priceCents: 98000,
  stockQuantity: 2,
});
const belt = product({
  slug: "braided-belt",
  name: "Braided Belt",
  priceCents: 42000,
  stockQuantity: 3,
  sizes: ["80", "85", "90"],
});
const scarf = product({
  slug: "silk-scarf",
  name: "Silk Scarf",
  stockQuantity: 0,
});

const cookie = (lines: unknown[], v: unknown = 1) =>
  JSON.stringify({ v, lines });
const cart = (...lines: [string, string | null, number][]): Cart => ({
  lines: lines.map(([slug, size, quantity]) => ({ slug, size, quantity })),
});

describe("parseCart", () => {
  it.each([
    undefined,
    "",
    "not json",
    "null",
    "[]",
    cookie([], 2),
    JSON.stringify({ v: 1 }),
  ])("treats %j as an empty cart", (raw) =>
    expect(parseCart(raw)).toEqual({ lines: [] }),
  );

  it("round-trips through serializeCart", () => {
    const value = cart(
      ["woven-leather-tote", null, 2],
      ["braided-belt", "85", 1],
    );
    expect(parseCart(serializeCart(value))).toEqual(value);
  });

  it("drops malformed lines and keeps good ones", () => {
    const parsed = parseCart(
      cookie([
        { s: "good-slug", z: null, q: 1 },
        { s: "../etc/passwd", z: null, q: 1 },
        { s: "UPPER", z: null, q: 1 },
        { s: "x|y", z: null, q: 1 },
        { s: "ok", z: "", q: 1 },
        { s: "ok", z: null, q: 0 },
        { s: "ok", z: null, q: -3 },
        { s: "ok", z: null, q: 1.5 },
        { s: "ok", z: null, q: "2" },
        null,
        "string",
      ]),
    );
    expect(parsed).toEqual(cart(["good-slug", null, 1]));
  });

  it("ignores a price smuggled into the cookie", () => {
    const parsed = parseCart(
      cookie([{ s: "woven-leather-tote", z: null, q: 1, p: 1 }]),
    );
    expect(parsed.lines[0]).toEqual({
      slug: "woven-leather-tote",
      size: null,
      quantity: 1,
    });
  });

  it("merges duplicate lines and caps quantities", () => {
    const parsed = parseCart(
      cookie([
        { s: "a", z: null, q: 999 },
        { s: "b", z: "M", q: 4 },
        { s: "b", z: "M", q: 4 },
        { s: "b", z: "M", q: 4 },
      ]),
    );
    expect(parsed).toEqual(
      cart(["a", null, MAX_PER_LINE], ["b", "M", MAX_PER_LINE]),
    );
  });

  it("keeps at most MAX_LINES lines", () => {
    const lines = Array.from({ length: MAX_LINES + 5 }, (_, i) => ({
      s: `p${i}`,
      z: null,
      q: 1,
    }));
    expect(parseCart(cookie(lines)).lines).toHaveLength(MAX_LINES);
  });
});

describe("applyAdd", () => {
  it("adds to an empty cart, then increments the same line", () => {
    const first = applyAdd({ lines: [] }, product(), null);
    expect(first).toMatchObject({ ok: true, message: "Added to bag." });
    const second = applyAdd(first.cart, product(), null);
    expect(second.cart).toEqual(cart(["woven-leather-tote", null, 2]));
  });

  it("caps at stock and says how many are available", () => {
    const two = applyAdd(applyAdd({ lines: [] }, bag, null).cart, bag, null);
    expect(two.cart).toEqual(cart(["top-handle-bag", null, 2]));
    const third = applyAdd(two.cart, bag, null);
    expect(third.ok).toBe(false);
    expect(third.message).toBe("Only 2 available — you have 2 in your bag.");
    expect(third.cart).toBe(two.cart);
  });

  it("partially fills a multi-unit add up to stock", () => {
    const result = applyAdd({ lines: [] }, bag, null, 5);
    expect(result.cart).toEqual(cart(["top-handle-bag", null, 2]));
    expect(result.ok).toBe(true);
    expect(result.message).toContain("Added 2. Only 2 available");
  });

  it("shares one product's stock across its sizes", () => {
    let current: Cart = { lines: [] };
    current = applyAdd(current, belt, "85").cart;
    current = applyAdd(current, belt, "85").cart;
    current = applyAdd(current, belt, "90").cart;
    expect(current).toEqual(
      cart(["braided-belt", "85", 2], ["braided-belt", "90", 1]),
    );

    const fourth = applyAdd(current, belt, "80");
    expect(fourth.ok).toBe(false);
    expect(fourth.message).toBe("Only 3 available — you have 3 in your bag.");
  });

  it("refuses out-of-stock and unknown products", () => {
    expect(applyAdd({ lines: [] }, scarf, null)).toMatchObject({
      ok: false,
      message: "Silk Scarf is out of stock.",
      cart: { lines: [] },
    });
    expect(applyAdd({ lines: [] }, undefined, null).ok).toBe(false);
  });

  it.each([
    [belt, null, "Select a size."],
    [belt, "200", "Braided Belt doesn't come in size 200."],
    [product(), "M", "Woven Leather Tote doesn't come in sizes."],
  ] as const)("validates size %#", (item, size, message) => {
    expect(applyAdd({ lines: [] }, item, size)).toMatchObject({
      ok: false,
      message,
    });
  });

  it("enforces the per-line limit even with plenty of stock", () => {
    const full = cart(["woven-leather-tote", null, MAX_PER_LINE]);
    expect(applyAdd(full, product(), null)).toMatchObject({
      ok: false,
      message: `You can add up to ${MAX_PER_LINE} of each item.`,
    });
  });

  it("refuses a new line when the bag is full", () => {
    const full: Cart = {
      lines: Array.from({ length: MAX_LINES }, (_, i) => ({
        slug: `p${i}`,
        size: null,
        quantity: 1,
      })),
    };
    expect(applyAdd(full, product(), null).ok).toBe(false);
  });
});

describe("applySetQuantity / applyRemove", () => {
  const key = lineKey("braided-belt", "85");

  it("sets a quantity within stock", () => {
    const result = applySetQuantity(
      cart(["braided-belt", "85", 1]),
      belt,
      key,
      3,
    );
    expect(result).toMatchObject({
      ok: true,
      cart: cart(["braided-belt", "85", 3]),
    });
  });

  it("clamps to stock left after the product's other lines", () => {
    const start = cart(["braided-belt", "85", 1], ["braided-belt", "90", 2]);
    const result = applySetQuantity(start, belt, key, 5);
    expect(result.cart).toEqual(
      cart(["braided-belt", "85", 1], ["braided-belt", "90", 2]),
    );
    expect(result).toMatchObject({
      ok: false,
      message: "Only 3 Braided Belt available.",
    });
  });

  it("removes the line at 0 or below", () => {
    expect(
      applySetQuantity(cart(["braided-belt", "85", 2]), belt, key, 0).cart,
    ).toEqual({ lines: [] });
    expect(
      applySetQuantity(cart(["braided-belt", "85", 2]), belt, key, -4).cart,
    ).toEqual({ lines: [] });
  });

  it("removes a line whose product has sold out", () => {
    const result = applySetQuantity(
      cart(["silk-scarf", null, 1]),
      scarf,
      lineKey("silk-scarf", null),
      2,
    );
    expect(result).toMatchObject({ ok: false, cart: { lines: [] } });
  });

  it("reports a missing line instead of inventing one", () => {
    expect(applySetQuantity({ lines: [] }, belt, key, 1).ok).toBe(false);
    expect(applyRemove({ lines: [] }, key).ok).toBe(false);
  });

  it("removes exactly the keyed line", () => {
    const start = cart(["braided-belt", "85", 1], ["braided-belt", "90", 1]);
    expect(applyRemove(start, key).cart).toEqual(
      cart(["braided-belt", "90", 1]),
    );
  });
});

describe("reconcile", () => {
  const catalogue = (...items: CartProduct[]) =>
    new Map(items.map((item) => [item.slug, item]));

  it("prices lines from the database and sums the subtotal in cents", () => {
    const view = reconcile(
      cart(["woven-leather-tote", null, 2], ["braided-belt", "85", 1]),
      catalogue(product(), belt),
    );
    expect(
      view.lines.map((line) => [line.unitPriceCents, line.lineTotalCents]),
    ).toEqual([
      [165000, 330000],
      [42000, 42000],
    ]);
    expect(view.subtotalCents).toBe(372000);
    expect(view.itemCount).toBe(3);
    expect(view.notices).toEqual([]);
  });

  it("uses today's price, whatever was true when it was added", () => {
    const repriced = product({ priceCents: 150000 });
    expect(
      reconcile(cart(["woven-leather-tote", null, 1]), catalogue(repriced))
        .subtotalCents,
    ).toBe(150000);
  });

  it("drops missing, sold-out and no-longer-offered lines with notices", () => {
    const view = reconcile(
      cart(
        ["gone-product", null, 1],
        ["silk-scarf", null, 1],
        ["braided-belt", "75", 1],
      ),
      catalogue(scarf, belt),
    );
    expect(view.lines).toEqual([]);
    expect(view.cart).toEqual({ lines: [] });
    expect(view.notices).toEqual([
      "An item in your bag is no longer available.",
      "Silk Scarf is sold out right now.",
      "Braided Belt (size 75) is no longer offered.",
    ]);
  });

  it("clamps when stock fell after adding, across sizes", () => {
    const lowBelt = { ...belt, stockQuantity: 2 };
    const view = reconcile(
      cart(["braided-belt", "85", 2], ["braided-belt", "90", 1]),
      catalogue(lowBelt),
    );
    expect(view.cart).toEqual(cart(["braided-belt", "85", 2]));
    expect(view.notices).toEqual([
      "Braided Belt (size 90) is sold out right now.",
    ]);
  });

  it("adjusts quantity with a 'right now' notice when stock fell", () => {
    const view = reconcile(
      cart(["braided-belt", "85", 3]),
      catalogue({ ...belt, stockQuantity: 1 }),
    );
    expect(view.cart).toEqual(cart(["braided-belt", "85", 1]));
    expect(view.notices).toEqual([
      "Only 1 Braided Belt available right now — quantity adjusted.",
    ]);
  });

  it("shows a hidden line again once stock returns, since rendering never saves", () => {
    const saved = cart(["braided-belt", "85", 2], ["braided-belt", "90", 1]);
    expect(
      reconcile(saved, catalogue({ ...belt, stockQuantity: 2 })).lines,
    ).toHaveLength(1);
    expect(reconcile(saved, catalogue(belt)).lines).toHaveLength(2);
  });

  it("reports the room each line has for the + button", () => {
    const view = reconcile(
      cart(["braided-belt", "85", 1], ["braided-belt", "90", 1]),
      catalogue(belt),
    );
    expect(view.lines.map((line) => line.maxQuantity)).toEqual([2, 2]);
  });
});

describe("prepareForChange", () => {
  const catalogue = (...items: CartProduct[]) =>
    new Map(items.map((item) => [item.slug, item]));

  it("keeps another product's line that is only sold out right now", () => {
    const start = cart(
      ["silk-scarf", null, 1],
      ["woven-leather-tote", null, 1],
    );
    const prepared = prepareForChange(
      start,
      catalogue(scarf, product()),
      "woven-leather-tote",
    );
    expect(prepared).toEqual(start);
  });

  it("leaves other products' quantities alone even above current stock", () => {
    const start = cart(
      ["top-handle-bag", null, 5],
      ["woven-leather-tote", null, 1],
    );
    expect(
      prepareForChange(start, catalogue(bag, product()), "woven-leather-tote"),
    ).toEqual(start);
  });

  it("prunes lines whose product was deleted or whose size is gone", () => {
    const start = cart(
      ["gone-product", null, 1],
      ["braided-belt", "75", 1],
      ["woven-leather-tote", null, 1],
    );
    expect(
      prepareForChange(start, catalogue(belt, product()), "woven-leather-tote"),
    ).toEqual(cart(["woven-leather-tote", null, 1]));
  });

  it("fully reconciles the product being changed", () => {
    const start = cart(["braided-belt", "85", 3], ["silk-scarf", null, 1]);
    const lowBelt = { ...belt, stockQuantity: 1 };
    expect(
      prepareForChange(start, catalogue(lowBelt, scarf), "braided-belt"),
    ).toEqual(cart(["braided-belt", "85", 1], ["silk-scarf", null, 1]));
  });

  it("with no target only prunes permanent problems", () => {
    const start = cart(["gone-product", null, 1], ["silk-scarf", null, 2]);
    expect(prepareForChange(start, catalogue(scarf), null)).toEqual(
      cart(["silk-scarf", null, 2]),
    );
  });
});

describe("line limits", () => {
  it("refuses to save a line that parseCart would drop", () => {
    const longSlug = product({ slug: "a".repeat(101) });
    expect(applyAdd({ lines: [] }, longSlug, null).ok).toBe(false);
    const longSize = product({ sizes: ["x".repeat(21)] });
    expect(applyAdd({ lines: [] }, longSize, "x".repeat(21)).ok).toBe(false);
  });

  it("round-trips a line at the maximum lengths", () => {
    const edge = product({ slug: "a".repeat(100), sizes: ["s".repeat(20)] });
    const added = applyAdd({ lines: [] }, edge, "s".repeat(20));
    expect(added.ok).toBe(true);
    expect(parseCart(serializeCart(added.cart))).toEqual(added.cart);
    expect(lineKey("a".repeat(100), "s".repeat(20))).toHaveLength(
      MAX_KEY_LENGTH,
    );
  });
});

describe("display prices", () => {
  it("maps cents to display units in the view", () => {
    const view = reconcile(
      cart(["woven-leather-tote", null, 2]),
      new Map([["woven-leather-tote", product()]]),
    );
    expect(view.lines[0]).toMatchObject({ unitPrice: 1650, lineTotal: 3300 });
    expect(view.subtotal).toBe(3300);
  });
});

describe("removePurchased", () => {
  const line = (slug: string, size: string | null, quantity: number) => ({
    slug,
    size,
    quantity,
  });

  it("removes only what the order bought, keeping later additions", () => {
    const cart = {
      lines: [
        line("tote", null, 2),
        line("belt", "85", 1),
        line("scarf", null, 1),
      ],
    };
    expect(
      removePurchased(cart, [line("tote", null, 1), line("belt", "85", 1)]),
    ).toEqual({
      lines: [line("tote", null, 1), line("scarf", null, 1)],
    });
  });

  it("matches size, and ignores items no longer in the bag", () => {
    const cart = { lines: [line("belt", "90", 1)] };
    expect(
      removePurchased(cart, [line("belt", "85", 1), line("gone", null, 3)]),
    ).toEqual(cart);
  });
});

describe("cartContains", () => {
  const line = (slug: string, size: string | null, quantity: number) => ({
    slug,
    size,
    quantity,
  });
  it("is true only when every ordered line is fully still in the bag", () => {
    const cart = { lines: [line("tote", null, 2), line("belt", "85", 1)] };
    expect(cartContains(cart, [line("tote", null, 2)])).toBe(true);
    expect(cartContains(cart, [line("tote", null, 3)])).toBe(false);
    expect(cartContains(cart, [line("belt", "90", 1)])).toBe(false);
    expect(cartContains(cart, [])).toBe(false);
  });
});
