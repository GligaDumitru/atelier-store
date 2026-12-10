import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CartProduct } from "@/lib/cart-core";
import { initialCartState } from "@/lib/cart-state";

// An in-memory cookie jar standing in for next/headers.
const jar = vi.hoisted(() => new Map<string, string>());
const getCartProducts = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/cart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cart")>();
  return { ...actual, getCartProducts };
});

const { addToCart, removeFromCart, setCartQuantity } =
  await import("@/app/cart/actions");

const catalogue: CartProduct[] = [
  {
    slug: "woven-leather-tote",
    name: "Woven Leather Tote",
    priceCents: 165000,
    stockQuantity: 20,
    sizes: null,
  },
  {
    slug: "top-handle-bag",
    name: "Top-Handle Bag",
    priceCents: 98000,
    stockQuantity: 2,
    sizes: null,
  },
  {
    slug: "braided-belt",
    name: "Braided Belt",
    priceCents: 42000,
    stockQuantity: 3,
    sizes: ["85", "90"],
  },
  {
    slug: "silk-scarf",
    name: "Silk Scarf",
    priceCents: 38000,
    stockQuantity: 0,
    sizes: null,
  },
];

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const stored = () => JSON.parse(jar.get("cart") ?? "null");

beforeEach(() => {
  jar.clear();
  getCartProducts.mockImplementation(
    async (slugs: string[]) =>
      new Map(
        catalogue.filter((p) => slugs.includes(p.slug)).map((p) => [p.slug, p]),
      ),
  );
});

describe("cart actions", () => {
  it("adds to the cookie and reports the count", async () => {
    await addToCart(
      initialCartState,
      form({ slug: "woven-leather-tote", size: "" }),
    );
    const state = await addToCart(
      initialCartState,
      form({ slug: "woven-leather-tote", size: "" }),
    );
    expect(state).toMatchObject({ ok: true, count: 2 });
    expect(stored()).toEqual({
      v: 1,
      lines: [{ s: "woven-leather-tote", z: null, q: 2 }],
    });
  });

  it("ignores any price the client sends", async () => {
    await addToCart(
      initialCartState,
      form({
        slug: "woven-leather-tote",
        size: "",
        price: "1",
        priceCents: "1",
      }),
    );
    expect(jar.get("cart")).not.toMatch(/price|"p"/);
  });

  it("refuses to go past stock", async () => {
    for (let i = 0; i < 2; i++)
      await addToCart(
        initialCartState,
        form({ slug: "top-handle-bag", size: "" }),
      );
    const third = await addToCart(
      initialCartState,
      form({ slug: "top-handle-bag", size: "" }),
    );
    expect(third).toMatchObject({ ok: false, count: 2 });
    expect(stored().lines[0].q).toBe(2);
  });

  it("rejects unknown products and invalid sizes without writing", async () => {
    expect(
      (await addToCart(initialCartState, form({ slug: "made-up", size: "" })))
        .ok,
    ).toBe(false);
    expect(
      (
        await addToCart(
          initialCartState,
          form({ slug: "braided-belt", size: "999" }),
        )
      ).ok,
    ).toBe(false);
    expect(jar.has("cart")).toBe(false);
  });

  it("normalises a tampered cookie against fresh stock before saving", async () => {
    jar.set(
      "cart",
      JSON.stringify({
        v: 1,
        lines: [
          { s: "top-handle-bag", z: null, q: 999, p: 1 },
          { s: "not-a-product", z: null, q: 3 },
        ],
      }),
    );
    await setCartQuantity(
      initialCartState,
      form({ key: "top-handle-bag|", quantity: "1" }),
    );
    expect(stored()).toEqual({
      v: 1,
      lines: [{ s: "top-handle-bag", z: null, q: 1 }],
    });
  });

  it("clamps quantity changes to stock shared across sizes", async () => {
    await addToCart(
      initialCartState,
      form({ slug: "braided-belt", size: "85" }),
    );
    await addToCart(
      initialCartState,
      form({ slug: "braided-belt", size: "90" }),
    );
    const state = await setCartQuantity(
      initialCartState,
      form({ key: "braided-belt|85", quantity: "5" }),
    );
    expect(state).toMatchObject({
      ok: false,
      message: "Only 3 Braided Belt available.",
    });
    expect(stored().lines).toEqual([
      { s: "braided-belt", z: "85", q: 2 },
      { s: "braided-belt", z: "90", q: 1 },
    ]);
  });

  it.each(["abc", "1.5", "1e3", "99999", ""])(
    "rejects quantity %j",
    async (quantity) => {
      await addToCart(
        initialCartState,
        form({ slug: "woven-leather-tote", size: "" }),
      );
      const state = await setCartQuantity(
        initialCartState,
        form({ key: "woven-leather-tote|", quantity }),
      );
      expect(state.ok).toBe(false);
      expect(stored().lines[0].q).toBe(1);
    },
  );

  it("removes a line and clears the cookie when the bag empties", async () => {
    await addToCart(
      initialCartState,
      form({ slug: "woven-leather-tote", size: "" }),
    );
    const state = await removeFromCart(
      initialCartState,
      form({ key: "woven-leather-tote|" }),
    );
    expect(state).toMatchObject({ ok: true, count: 0 });
    expect(jar.has("cart")).toBe(false);
  });

  it("doesn't delete a line that is only sold out right now when changing another", async () => {
    jar.set(
      "cart",
      JSON.stringify({ v: 1, lines: [{ s: "silk-scarf", z: null, q: 1 }] }),
    );
    const state = await addToCart(
      initialCartState,
      form({ slug: "woven-leather-tote", size: "" }),
    );
    expect(state.ok).toBe(true);
    expect(stored().lines).toEqual([
      { s: "silk-scarf", z: null, q: 1 },
      { s: "woven-leather-tote", z: null, q: 1 },
    ]);
  });

  it("answers inline instead of throwing when the database read fails", async () => {
    jar.set(
      "cart",
      JSON.stringify({
        v: 1,
        lines: [{ s: "woven-leather-tote", z: null, q: 1 }],
      }),
    );
    const before = jar.get("cart");
    getCartProducts.mockRejectedValue(new Error("neon timeout"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const added = await addToCart(
      initialCartState,
      form({ slug: "woven-leather-tote", size: "" }),
    );
    const updated = await setCartQuantity(
      initialCartState,
      form({ key: "woven-leather-tote|", quantity: "2" }),
    );

    expect(added).toMatchObject({
      ok: false,
      message: "Something went wrong. Try again.",
      count: 1,
    });
    expect(updated).toMatchObject({
      ok: false,
      message: "Something went wrong. Try again.",
    });
    expect(jar.get("cart")).toBe(before);
    errors.mockRestore();
  });

  it("still removes a line when the database read fails", async () => {
    jar.set(
      "cart",
      JSON.stringify({
        v: 1,
        lines: [{ s: "woven-leather-tote", z: null, q: 1 }],
      }),
    );
    getCartProducts.mockRejectedValue(new Error("neon timeout"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const state = await removeFromCart(
      initialCartState,
      form({ key: "woven-leather-tote|" }),
    );
    expect(state).toMatchObject({ ok: true, count: 0 });
    expect(jar.has("cart")).toBe(false);
    errors.mockRestore();
  });

  it("can change and remove a line at the maximum key length", async () => {
    const slug = "a".repeat(100);
    const size = "s".repeat(20);
    catalogue.push({
      slug,
      name: "Edge",
      priceCents: 1000,
      stockQuantity: 5,
      sizes: [size],
    });
    try {
      expect((await addToCart(initialCartState, form({ slug, size }))).ok).toBe(
        true,
      );
      const key = `${slug}|${size}`;
      expect(
        (await setCartQuantity(initialCartState, form({ key, quantity: "2" })))
          .ok,
      ).toBe(true);
      expect(stored().lines[0].q).toBe(2);
      expect((await removeFromCart(initialCartState, form({ key }))).ok).toBe(
        true,
      );
      expect(jar.has("cart")).toBe(false);
    } finally {
      catalogue.pop();
    }
  });
});
