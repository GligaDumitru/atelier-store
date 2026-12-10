import { describe, expect, it } from "vitest";
import {
  availabilityLabel,
  LOW_STOCK_AT,
  stockLabel,
  tileStockBadge,
  toStock,
} from "@/lib/stock";

describe("toStock", () => {
  it("draws the line at 0 and LOW_STOCK_AT", () => {
    expect(LOW_STOCK_AT).toBe(5);
    expect(toStock(0)).toEqual({ status: "out-of-stock" });
    expect(toStock(1)).toEqual({ status: "low-stock", remaining: 1 });
    expect(toStock(5)).toEqual({ status: "low-stock", remaining: 5 });
    expect(toStock(6)).toEqual({ status: "in-stock" });
  });
});

describe("stock labels", () => {
  it.each([
    [0, "Out of stock", "Out of stock"],
    [3, "Low stock — only 3 left", "Only 3 left"],
    [20, "In stock", null],
  ])("%i units: page %j, tile %j", (quantity, page, tile) => {
    expect(stockLabel(toStock(quantity))).toBe(page);
    expect(tileStockBadge(toStock(quantity))).toBe(tile);
  });

  it("shows admins exactly what shoppers see", () => {
    for (const quantity of [0, 1, 5, 6, 100]) {
      expect(availabilityLabel(quantity)).toBe(stockLabel(toStock(quantity)));
    }
  });
});
