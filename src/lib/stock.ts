// The three-state stock label, derived from `products.stock_quantity`. Pure,
// so client components (the admin stock form) can use it too.

export type StockStatus = "in-stock" | "low-stock" | "out-of-stock";

export type Stock = {
  status: StockStatus;
  /** Units left. Only meaningful for "low-stock". */
  remaining?: number;
};

/** At or below this many units a product reads as low stock. */
export const LOW_STOCK_AT = 5;

export const toStock = (quantity: number): Stock => {
  if (quantity <= 0) return { status: "out-of-stock" };
  if (quantity <= LOW_STOCK_AT)
    return { status: "low-stock", remaining: quantity };
  return { status: "in-stock" };
};

/** How the storefront presents a quantity, for admin screens. */
export function availabilityLabel(quantity: number): string {
  const stock = toStock(quantity);
  if (stock.status === "out-of-stock") return "Sold out";
  if (stock.status === "low-stock") return `Low stock (${stock.remaining} left)`;
  return "In stock";
}
