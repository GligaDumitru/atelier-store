"use server";

// The only code that changes the cart. Each action reads the cookie, re-reads
// the products involved fresh from the database, applies a pure rule from
// cart-core.ts, and writes the cookie back. The client sends a slug, a size,
// a line key or a quantity — never a price, which always comes from the DB.

import {
  type Cart,
  type CartResult,
  applyAdd,
  applyRemove,
  applySetQuantity,
  itemCount,
  reconcile,
} from "@/lib/cart-core";
import { getCartProducts, readCartCookie, writeCartCookie } from "@/lib/cart";
import type { CartActionState } from "@/lib/cart-state";

const MAX_FIELD = 120;

const field = (formData: FormData, name: string): string | null => {
  const value = formData.get(name);
  return typeof value === "string" && value.length <= MAX_FIELD ? value : null;
};

/** A whole number from a form field, or null. Bounds are enforced later. */
const intField = (formData: FormData, name: string): number | null => {
  const raw = field(formData, name);
  if (raw === null || !/^-?\d{1,3}$/.test(raw.trim())) return null;
  return Number(raw.trim());
};

/** Reconciles against fresh stock first, so stale lines never get saved. */
async function loadCart(extraSlugs: string[] = []) {
  const raw = await readCartCookie();
  const products = await getCartProducts([
    ...raw.lines.map((line) => line.slug),
    ...extraSlugs,
  ]);
  return { cart: reconcile(raw, products).cart, products };
}

async function save(result: CartResult): Promise<CartActionState> {
  await writeCartCookie(result.cart);
  return toState(result.cart, result.ok, result.message);
}

const toState = (cart: Cart, ok: boolean, message: string): CartActionState => ({
  ok,
  message,
  count: itemCount(cart),
  at: Date.now(),
});

export async function addToCart(
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const slug = field(formData, "slug");
  const size = field(formData, "size") || null;
  if (!slug) return toState({ lines: [] }, false, "Something went wrong. Try again.");

  const { cart, products } = await loadCart([slug]);
  return save(applyAdd(cart, products.get(slug), size, 1));
}

export async function setCartQuantity(
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const key = field(formData, "key");
  const quantity = intField(formData, "quantity");
  const { cart, products } = await loadCart();
  if (!key || quantity === null) {
    return toState(cart, false, "Choose a whole number.");
  }

  const slug = key.split("|")[0];
  return save(applySetQuantity(cart, products.get(slug), key, quantity));
}

export async function removeFromCart(
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const key = field(formData, "key");
  const { cart } = await loadCart();
  if (!key) return toState(cart, false, "That item is no longer in your bag.");
  return save(applyRemove(cart, key));
}
