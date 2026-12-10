import { describe, expect, it } from "vitest";
import { orderStatuses } from "@/db/schema";
import {
  addressLines,
  orderNumber,
  orderProgress,
  parseOrderPage,
  takePage,
} from "@/lib/orders-core";

describe("parseOrderPage", () => {
  it.each([
    [undefined, 1],
    ["1", 1],
    ["2", 2],
    ["1000", 1000],
    [["3", "9"], 3],
  ])("reads %j as page %i", (value, page) => {
    expect(parseOrderPage(value)).toBe(page);
  });

  it.each([
    "",
    "0",
    "-1",
    "1.5",
    "2abc",
    " 2",
    "02",
    "1e3",
    "1001",
    "9999999",
    "NaN",
  ])("falls back to page 1 for %j", (value) => {
    expect(parseOrderPage(value)).toBe(1);
  });
});

describe("takePage", () => {
  it("reports a next page only when the extra row came back", () => {
    expect(takePage([1, 2, 3], 2)).toEqual({ items: [1, 2], hasMore: true });
    expect(takePage([1, 2], 2)).toEqual({ items: [1, 2], hasMore: false });
    expect(takePage([], 2)).toEqual({ items: [], hasMore: false });
  });
});

describe("orderNumber", () => {
  it("shows the first eight characters, upper case", () => {
    expect(orderNumber("3f2a9c1e-0000-4000-8000-000000000000")).toBe(
      "3F2A9C1E",
    );
  });
});

describe("addressLines", () => {
  const address = {
    line1: "1 Main St",
    line2: null,
    city: "Springfield",
    state: "IL",
    postalCode: "62701",
    country: "US",
  };

  it("joins city, state and postal code and skips empty parts", () => {
    expect(addressLines({ name: "Ada Lovelace", address })).toEqual([
      "Ada Lovelace",
      "1 Main St",
      "Springfield, IL 62701",
      "US",
    ]);
  });

  it("copes with missing locality parts", () => {
    expect(
      addressLines({
        name: "Ada",
        address: { ...address, line2: "Flat 2", city: null, state: null },
      }),
    ).toEqual(["Ada", "1 Main St", "Flat 2", "62701", "US"]);
  });
});

describe("orderProgress", () => {
  const states = (status: Parameters<typeof orderProgress>[0]) =>
    orderProgress(status).steps.map((step) => step.state);

  it("walks an order through to payment confirmed", () => {
    expect(states("pending")).toEqual(["done", "current", "upcoming"]);
    expect(states("processing")).toEqual(["done", "done", "current"]);
    expect(states("paid")).toEqual(["done", "done", "done"]);
    expect(orderProgress("paid").outcome).toBeNull();
  });

  it.each([
    ["failed", ["done", "done", "upcoming"], "Payment failed"],
    ["expired", ["done", "upcoming", "upcoming"], "Checkout expired"],
    ["cancelled", ["done", "upcoming", "upcoming"], "Checkout cancelled"],
    ["needs_review", ["done", "done", "upcoming"], "Under review"],
  ] as const)(
    "shows %s as an outcome with no step in progress",
    (status, expected, outcome) => {
      expect(states(status)).toEqual(expected);
      expect(orderProgress(status).outcome).toBe(outcome);
    },
  );

  it("covers every status with exactly one current step or an outcome", () => {
    for (const status of orderStatuses) {
      const { steps, outcome } = orderProgress(status);
      const current = steps.filter((step) => step.state === "current").length;
      expect(current + (outcome ? 1 : 0)).toBe(status === "paid" ? 0 : 1);
    }
  });
});
