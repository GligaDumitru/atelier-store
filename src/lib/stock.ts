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

/**
 * The shopper-facing label, used on the product page and, through
 * `availabilityLabel`, on admin screens, so both always say the same thing.
 */
export const stockLabel = ({ status, remaining }: Stock): string => {
  switch (status) {
    case "in-stock":
      return "In stock";
    case "low-stock":
      return remaining ? `Low stock — only ${remaining} left` : "Low stock";
    case "out-of-stock":
      return "Out of stock";
  }
};

/** The short badge on product tiles; `null` when there's nothing to flag. */
export const tileStockBadge = ({ status, remaining }: Stock): string | null => {
  switch (status) {
    case "in-stock":
      return null;
    case "low-stock":
      return remaining ? `Only ${remaining} left` : "Low stock";
    case "out-of-stock":
      return "Out of stock";
  }
};

/** What shoppers see for a raw quantity, for admin screens. */
export const availabilityLabel = (quantity: number): string =>
  stockLabel(toStock(quantity));
