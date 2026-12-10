// Cart rules, as pure functions: no Next.js, no database. Everything that can
// be wrong about a cart — parsing an untrusted cookie, the stock cap, prices,
// the subtotal — lives here so it can be unit-tested directly.
//
// The cart cookie holds only what the shopper chose (slug, size, quantity).
// Names, prices and stock always come from the database via `CartProduct`, so
// a tampered cookie can never change a price or exceed stock.

/** Distinct lines a cart may hold; keeps the cookie far below 4 KB. */
export const MAX_LINES = 20;
/** Units of one line (product + size) a cart may hold. */
export const MAX_PER_LINE = 10;

const COOKIE_VERSION = 1;
/** Lower-case words joined by single hyphens, e.g. "woven-leather-tote". */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Longest slug / size a cart line may hold; `parseCart` drops longer ones. */
export const MAX_SLUG_LENGTH = 100;
export const MAX_SIZE_LENGTH = 20;
/** Longest line key (`slug|size`), so form fields accept every valid line. */
export const MAX_KEY_LENGTH = MAX_SLUG_LENGTH + 1 + MAX_SIZE_LENGTH;

export type CartLine = {
  slug: string;
  /** `null` for products without a size axis. */
  size: string | null;
  quantity: number;
};

export type Cart = { lines: CartLine[] };

/** What the cart needs to know about a product, read fresh from the DB. */
export type CartProduct = {
  slug: string;
  name: string;
  priceCents: number;
  stockQuantity: number;
  /** `null` when the product has no size axis. */
  sizes: string[] | null;
  image?: { src: string; alt: string };
};

export type CartResult = { cart: Cart; ok: boolean; message: string };

export type CartViewLine = {
  key: string;
  slug: string;
  name: string;
  size: string | null;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  /** Display units (dollars), mapped here so components never divide cents. */
  unitPrice: number;
  lineTotal: number;
  /** Most this line can hold, given stock already used by the product's other lines. */
  maxQuantity: number;
  image?: { src: string; alt: string };
};

export type CartView = {
  /** The cart after reconciling against current stock; what to persist next. */
  cart: Cart;
  lines: CartViewLine[];
  itemCount: number;
  subtotalCents: number;
  /** Display units (dollars). */
  subtotal: number;
  /** Changes made while reconciling, to tell the shopper about. */
  notices: string[];
};

const emptyCart = (): Cart => ({ lines: [] });

/** Stable identity of a line. Slugs cannot contain `|`, so it is unambiguous. */
export const lineKey = (slug: string, size: string | null) =>
  `${slug}|${size ?? ""}`;

const keyOf = (line: CartLine) => lineKey(line.slug, line.size);

const isQuantity = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

/**
 * The cart from its cookie value. Anything malformed — bad JSON, wrong
 * version, bad slugs, non-integer or negative quantities — is dropped rather
 * than trusted. Duplicate lines are merged; quantities are capped.
 */
export function parseCart(raw: string | undefined): Cart {
  if (!raw) return emptyCart();

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyCart();
  }
  if (
    typeof data !== "object" ||
    data === null ||
    (data as { v?: unknown }).v !== COOKIE_VERSION ||
    !Array.isArray((data as { lines?: unknown }).lines)
  ) {
    return emptyCart();
  }

  const merged = new Map<string, CartLine>();
  for (const entry of (data as { lines: unknown[] }).lines) {
    if (typeof entry !== "object" || entry === null) continue;
    const { s, z, q } = entry as { s?: unknown; z?: unknown; q?: unknown };
    if (
      typeof s !== "string" ||
      s.length > MAX_SLUG_LENGTH ||
      !SLUG_PATTERN.test(s)
    ) {
      continue;
    }
    if (
      z !== null &&
      (typeof z !== "string" || !z || z.length > MAX_SIZE_LENGTH)
    ) {
      continue;
    }
    if (!isQuantity(q)) continue;

    const key = lineKey(s, z);
    const existing = merged.get(key);
    if (existing) {
      existing.quantity = Math.min(existing.quantity + q, MAX_PER_LINE);
    } else if (merged.size < MAX_LINES) {
      merged.set(key, {
        slug: s,
        size: z,
        quantity: Math.min(q, MAX_PER_LINE),
      });
    }
  }

  return { lines: [...merged.values()] };
}

export const serializeCart = (cart: Cart): string =>
  JSON.stringify({
    v: COOKIE_VERSION,
    lines: cart.lines.map(({ slug, size, quantity }) => ({
      s: slug,
      z: size,
      q: quantity,
    })),
  });

/** Units of a product across all of its lines (sizes), optionally skipping one. */
const quantityOfProduct = (cart: Cart, slug: string, exceptKey?: string) =>
  cart.lines
    .filter((line) => line.slug === slug && keyOf(line) !== exceptKey)
    .reduce((sum, line) => sum + line.quantity, 0);

export const itemCount = (cart: Cart) =>
  cart.lines.reduce((sum, line) => sum + line.quantity, 0);

/** Why `size` is not valid for `product`, or `null` when it is. */
function sizeError(product: CartProduct, size: string | null): string | null {
  const sizes = product.sizes?.length ? product.sizes : null;
  if (sizes && size === null) return "Select a size.";
  if (!sizes && size !== null) return `${product.name} doesn't come in sizes.`;
  if (sizes && size !== null && !sizes.includes(size)) {
    return `${product.name} doesn't come in size ${size}.`;
  }
  return null;
}

const fail = (cart: Cart, message: string): CartResult => ({
  cart,
  ok: false,
  message,
});

const availableMessage = (product: CartProduct, inCart: number) =>
  `Only ${product.stockQuantity} available — you have ${inCart} in your bag.`;

/**
 * Adds `quantity` of a product. Stock is per product, not per size, so the
 * cap is the product's total across every size line in the cart.
 */
export function applyAdd(
  cart: Cart,
  product: CartProduct | undefined,
  size: string | null,
  quantity = 1,
): CartResult {
  if (!product) return fail(cart, "This product is no longer available.");
  if (!isQuantity(quantity))
    return fail(cart, "Choose a quantity of at least 1.");
  // Never save a line that parseCart would drop on the next read.
  if (
    product.slug.length > MAX_SLUG_LENGTH ||
    !SLUG_PATTERN.test(product.slug) ||
    (size !== null && (!size || size.length > MAX_SIZE_LENGTH))
  ) {
    return fail(cart, "This item can't be added to your bag.");
  }

  const invalidSize = sizeError(product, size);
  if (invalidSize) return fail(cart, invalidSize);
  if (product.stockQuantity <= 0)
    return fail(cart, `${product.name} is out of stock.`);

  const key = lineKey(product.slug, size);
  const existing = cart.lines.find((line) => keyOf(line) === key);
  if (!existing && cart.lines.length >= MAX_LINES) {
    return fail(cart, "Your bag is full. Remove something to add more.");
  }

  const inCart = quantityOfProduct(cart, product.slug);
  const stockRoom = product.stockQuantity - inCart;
  if (stockRoom <= 0) return fail(cart, availableMessage(product, inCart));

  const lineRoom = MAX_PER_LINE - (existing?.quantity ?? 0);
  if (lineRoom <= 0) {
    return fail(cart, `You can add up to ${MAX_PER_LINE} of each item.`);
  }

  const added = Math.min(quantity, stockRoom, lineRoom);
  const lines = existing
    ? cart.lines.map((line) =>
        keyOf(line) === key
          ? { ...line, quantity: line.quantity + added }
          : line,
      )
    : [...cart.lines, { slug: product.slug, size, quantity: added }];
  const next = { lines };

  if (added < quantity) {
    return {
      cart: next,
      ok: true,
      message:
        added < stockRoom
          ? `Added ${added}. You can add up to ${MAX_PER_LINE} of each item.`
          : `Added ${added}. ${availableMessage(product, inCart + added)}`,
    };
  }
  return { cart: next, ok: true, message: "Added to bag." };
}

/** Sets a line's quantity, clamped to stock; 0 or less removes the line. */
export function applySetQuantity(
  cart: Cart,
  product: CartProduct | undefined,
  key: string,
  quantity: number,
): CartResult {
  const line = cart.lines.find((candidate) => keyOf(candidate) === key);
  if (!line) return fail(cart, "That item is no longer in your bag.");
  if (!Number.isSafeInteger(quantity))
    return fail(cart, "Choose a whole number.");
  if (quantity <= 0) return applyRemove(cart, key);

  if (!product) {
    return {
      ...applyRemove(cart, key),
      ok: false,
      message: "This product is no longer available and was removed.",
    };
  }

  const others = quantityOfProduct(cart, line.slug, key);
  const max = Math.min(MAX_PER_LINE, product.stockQuantity - others);
  if (max <= 0) {
    return {
      ...applyRemove(cart, key),
      ok: false,
      message: `${product.name} is out of stock and was removed.`,
    };
  }

  const next = Math.min(quantity, max);
  const lines = cart.lines.map((candidate) =>
    keyOf(candidate) === key ? { ...candidate, quantity: next } : candidate,
  );

  if (next < quantity) {
    return {
      cart: { lines },
      ok: false,
      message:
        max === MAX_PER_LINE
          ? `You can add up to ${MAX_PER_LINE} of each item.`
          : `Only ${product.stockQuantity} ${product.name} available.`,
    };
  }
  return { cart: { lines }, ok: true, message: "Quantity updated." };
}

export function applyRemove(cart: Cart, key: string): CartResult {
  const lines = cart.lines.filter((line) => keyOf(line) !== key);
  return lines.length === cart.lines.length
    ? fail(cart, "That item is no longer in your bag.")
    : { cart: { lines }, ok: true, message: "Removed from bag." };
}

const describe = (product: CartProduct, size: string | null) =>
  size ? `${product.name} (size ${size})` : product.name;

/**
 * The cart as it can actually be bought right now: lines for missing or
 * sold-out products dropped, sizes no longer offered dropped, quantities
 * clamped to current stock, and prices taken from the database.
 *
 * Rendering is read-only, so this is a view: the cookie keeps the original
 * lines until the next cart action saves the reconciled cart. If stock comes
 * back first, a hidden line reappears — hence notices say "right now" and
 * never promise a line "was removed".
 */
export function reconcile(
  cart: Cart,
  products: ReadonlyMap<string, CartProduct>,
): CartView {
  const notices: string[] = [];
  const kept: { line: CartLine; product: CartProduct }[] = [];
  const used = new Map<string, number>();

  for (const line of cart.lines) {
    const product = products.get(line.slug);
    if (!product) {
      notices.push("An item in your bag is no longer available.");
      continue;
    }
    if (sizeError(product, line.size)) {
      notices.push(`${describe(product, line.size)} is no longer offered.`);
      continue;
    }

    const room = Math.min(
      MAX_PER_LINE,
      product.stockQuantity - (used.get(product.slug) ?? 0),
    );
    if (room <= 0) {
      notices.push(`${describe(product, line.size)} is sold out right now.`);
      continue;
    }

    const quantity = Math.min(line.quantity, room);
    if (quantity < line.quantity) {
      notices.push(
        `Only ${product.stockQuantity} ${product.name} available right now — quantity adjusted.`,
      );
    }
    used.set(product.slug, (used.get(product.slug) ?? 0) + quantity);
    kept.push({ line: { ...line, quantity }, product });
  }

  const lines: CartViewLine[] = kept.map(({ line, product }) => ({
    key: keyOf(line),
    slug: product.slug,
    name: product.name,
    size: line.size,
    quantity: line.quantity,
    unitPriceCents: product.priceCents,
    lineTotalCents: product.priceCents * line.quantity,
    unitPrice: product.priceCents / 100,
    lineTotal: (product.priceCents * line.quantity) / 100,
    maxQuantity: Math.min(
      MAX_PER_LINE,
      line.quantity + product.stockQuantity - (used.get(product.slug) ?? 0),
    ),
    ...(product.image ? { image: product.image } : {}),
  }));

  const subtotalCents = lines.reduce(
    (sum, line) => sum + line.lineTotalCents,
    0,
  );
  return {
    cart: { lines: kept.map(({ line }) => line) },
    lines,
    itemCount: lines.reduce((sum, line) => sum + line.quantity, 0),
    subtotalCents,
    subtotal: subtotalCents / 100,
    notices,
  };
}

/**
 * The cart a cart action should build on before applying its change.
 *
 * - Lines of `slug` (the product being changed) are fully reconciled against
 *   fresh stock.
 * - Other lines are pruned only for *permanent* reasons: the product no
 *   longer exists, or the size is no longer offered. Their quantities are
 *   left alone, so a product that is merely sold out right now stays saved
 *   and reappears on restock instead of being silently deleted by an
 *   unrelated change.
 *
 * `products` must hold every product in the cart; a slug missing from it is
 * treated as deleted.
 */
export function prepareForChange(
  cart: Cart,
  products: ReadonlyMap<string, CartProduct>,
  slug: string | null,
): Cart {
  const own = slug
    ? reconcile(
        { lines: cart.lines.filter((line) => line.slug === slug) },
        products,
      ).cart.lines
    : [];
  const ownByKey = new Map(own.map((line) => [keyOf(line), line]));

  return {
    lines: cart.lines.flatMap((line) => {
      if (line.slug === slug) {
        const next = ownByKey.get(keyOf(line));
        return next ? [next] : [];
      }
      const product = products.get(line.slug);
      return product && !sizeError(product, line.size) ? [line] : [];
    }),
  };
}

/**
 * The cart minus what an order bought: each bought line (slug + size) is
 * reduced by the quantity ordered, and dropped at zero. Lines the shopper
 * added after checkout started are kept.
 */
export function removePurchased(cart: Cart, bought: CartLine[]): Cart {
  const remaining = new Map<string, number>();
  for (const line of bought) {
    const key = keyOf(line);
    remaining.set(key, (remaining.get(key) ?? 0) + line.quantity);
  }
  return {
    lines: cart.lines.flatMap((line) => {
      const key = keyOf(line);
      const take = Math.min(line.quantity, remaining.get(key) ?? 0);
      if (take === 0) return [line];
      remaining.set(key, (remaining.get(key) ?? 0) - take);
      return line.quantity > take
        ? [{ ...line, quantity: line.quantity - take }]
        : [];
    }),
  };
}

/** Whether every line of an order is still fully in the cart. */
export const cartContains = (cart: Cart, bought: CartLine[]): boolean =>
  bought.length > 0 &&
  bought.every((item) => {
    const line = cart.lines.find(
      (candidate) => keyOf(candidate) === keyOf(item),
    );
    return line !== undefined && line.quantity >= item.quantity;
  });
