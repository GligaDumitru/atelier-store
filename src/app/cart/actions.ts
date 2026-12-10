"use server";

// The only code that changes the cart. Each action reads the cookie, re-reads
// the products in the bag fresh from the database, applies a pure rule from
// cart-core.ts, and writes the cookie back. The client sends a slug, a size, a
// line key or a quantity — never a price, which always comes from the DB.
//
// Other lines keep their quantities: a product that is sold out *right now*
// is hidden on /cart but not deleted, so it comes back on restock. Lines whose
// product was deleted or whose size is gone are pruned (see prepareForChange).
import { getCartProducts, readCartCookie, writeCartCookie } from "@/lib/cart";
import {
  applyAdd,
  applyRemove,
  applySetQuantity,
  itemCount,
  MAX_KEY_LENGTH,
  MAX_SIZE_LENGTH,
  MAX_SLUG_LENGTH,
  prepareForChange,
  type Cart,
  type CartProduct,
  type CartResult,
} from "@/lib/cart-core";
import type { CartActionState } from "@/lib/cart-state";
import { log } from "@/lib/log";

const UNAVAILABLE = "Something went wrong. Try again.";

/**
 * A string form field no longer than `max`, else null. Limits come from
 * cart-core, so every line the cookie can hold can also be changed or
 * removed through these forms.
 */
const field = (
  formData: FormData,
  name: string,
  max: number,
): string | null => {
  const value = formData.get(name);
  return typeof value === "string" && value.length <= max ? value : null;
};

/** A whole number from a form field, or null. Bounds are enforced later. */
const intField = (formData: FormData, name: string): number | null => {
  const raw = field(formData, name, 8);
  if (raw === null || !/^-?\d{1,3}$/.test(raw.trim())) return null;
  return Number(raw.trim());
};

/** The slug part of a line key (`slug|size`). */
const slugOf = (key: string) => key.split("|")[0];

/**
 * The cookie's cart ready for a change to `slug` (see `prepareForChange`),
 * plus that product, from one fresh read of every product in the bag.
 * `null` when the database read fails, so the action can answer inline
 * instead of throwing to the page's error boundary.
 */
async function loadFor(
  slug: string | null,
): Promise<{ cart: Cart; product: CartProduct | undefined } | null> {
  const raw = await readCartCookie();
  try {
    const products = await getCartProducts([
      ...raw.lines.map((line) => line.slug),
      ...(slug ? [slug] : []),
    ]);
    return {
      cart: prepareForChange(raw, products, slug),
      product: slug ? products.get(slug) : undefined,
    };
  } catch (error) {
    log.error("cart.product_read_failed", { slug }, error);
    return null;
  }
}

async function save(result: CartResult): Promise<CartActionState> {
  await writeCartCookie(result.cart);
  return toState(result.cart, result.ok, result.message);
}

const toState = (
  cart: Cart,
  ok: boolean,
  message: string,
): CartActionState => ({
  ok,
  message,
  count: itemCount(cart),
  at: Date.now(),
});

const failure = async (message: string): Promise<CartActionState> =>
  toState(await readCartCookie(), false, message);

export async function addToCart(
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const slug = field(formData, "slug", MAX_SLUG_LENGTH);
  const size = field(formData, "size", MAX_SIZE_LENGTH) || null;
  if (!slug) return failure(UNAVAILABLE);

  const loaded = await loadFor(slug);
  if (!loaded) return failure(UNAVAILABLE);
  return save(applyAdd(loaded.cart, loaded.product, size, 1));
}

export async function setCartQuantity(
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const key = field(formData, "key", MAX_KEY_LENGTH);
  const quantity = intField(formData, "quantity");
  if (!key || quantity === null) return failure("Choose a whole number.");

  const loaded = await loadFor(slugOf(key));
  if (!loaded) return failure(UNAVAILABLE);
  return save(applySetQuantity(loaded.cart, loaded.product, key, quantity));
}

export async function removeFromCart(
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const key = field(formData, "key", MAX_KEY_LENGTH);
  if (!key) return failure("That item is no longer in your bag.");

  // Removing needs no product data, so if the read fails still remove the
  // line from the cookie as it is rather than refusing.
  const loaded = await loadFor(null);
  return save(applyRemove(loaded?.cart ?? (await readCartCookie()), key));
}
