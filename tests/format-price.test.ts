import { describe, expect, it, vi } from "vitest";

// catalogue.ts opens a DB client on import; formatting needs none of it.
vi.mock("@/db", () => ({ db: {} }));

const { formatPrice } = await import("@/lib/catalogue");

describe("formatPrice", () => {
  it.each([
    [1650, "$1,650"],
    [0, "$0"],
    [19.5, "$19.50"],
    [39, "$39"],
    [0.05, "$0.05"],
    [1234.56, "$1,234.56"],
  ])("formats %d as %s", (price, expected) => {
    expect(formatPrice(price)).toBe(expected);
  });

  it("keeps a unit price consistent with its line total", () => {
    // 1950 cents × 2: the unit price must not round up to $20.
    expect(formatPrice(1950 / 100)).toBe("$19.50");
    expect(formatPrice((1950 * 2) / 100)).toBe("$39");
  });
});
