// Server side of the cart: the cookie it lives in, and fresh product reads.
//
// The cart is one httpOnly cookie holding slugs, sizes and quantities only
// (see cart-core.ts). There is no cart table: that keeps guests, sign-in and
// abandoned carts free of extra machinery. When checkout arrives the cart can
// move into the database without changing the actions or the UI.

import "server-only";
import { asc, inArray } from "drizzle-orm";
import { cookies } from "next/headers";
import { cache } from "react";
import { db } from "@/db";
import { products } from "@/db/schema";
import {
  itemCount,
  parseCart,
  reconcile,
  removePurchased,
  serializeCart,
  type Cart,
  type CartLine,
  type CartProduct,
  type CartView,
} from "@/lib/cart-core";
import { configuredAppUrl } from "@/lib/origin";

const CART_COOKIE = "cart";
/** Recent orders whose items were taken out of the bag, so a revisit can't do it twice. */
const PURCHASED_COOKIE = "cart_purchased";
const PURCHASED_REMEMBERED = 10;
const THIRTY_DAYS = 60 * 60 * 24 * 30;

/** Secure cookies whenever the site is served over https. */
const secure = configuredAppUrl()?.startsWith("https://") ?? false;

export async function readCartCookie(): Promise<Cart> {
  return parseCart((await cookies()).get(CART_COOKIE)?.value);
}

/** Only callable from server actions and route handlers. */
export async function writeCartCookie(cart: Cart): Promise<void> {
  const store = await cookies();
  if (cart.lines.length === 0) {
    store.delete(CART_COOKIE);
    return;
  }
  store.set(CART_COOKIE, serializeCart(cart), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: THIRTY_DAYS,
  });
}

/**
 * Name, price, stock and thumbnail for each slug, read straight from the
 * database. Deliberately **not** `use cache`: catalogue reads are cached for
 * minutes, and the cart must check stock and charge prices as they are now.
 */
export async function getCartProducts(
  slugs: string[],
): Promise<Map<string, CartProduct>> {
  const unique = [...new Set(slugs)];
  if (unique.length === 0) return new Map();

  const rows = await db.query.products.findMany({
    columns: {
      slug: true,
      name: true,
      priceCents: true,
      stockQuantity: true,
      sizes: true,
    },
    with: {
      images: {
        columns: { src: true, alt: true },
        orderBy: (images) => asc(images.position),
        limit: 1,
      },
    },
    where: inArray(products.slug, unique),
  });

  return new Map(
    rows.map((row) => [
      row.slug,
      {
        slug: row.slug,
        name: row.name,
        priceCents: row.priceCents,
        stockQuantity: row.stockQuantity,
        sizes: row.sizes?.length ? row.sizes : null,
        ...(row.images[0] ? { image: row.images[0] } : {}),
      },
    ]),
  );
}

/**
 * The cart checked against current stock and prices. Read-only: rendering
 * cannot set cookies, so the reconciled cart is what the next action saves.
 * Cached per request, so the page and anything else share one DB read.
 */
export const getCart = cache(async (): Promise<CartView> => {
  const cart = await readCartCookie();
  const products = await getCartProducts(cart.lines.map((line) => line.slug));
  return reconcile(cart, products);
});

/**
 * Units in the bag, from the cookie alone: cheap enough for the header on
 * every page. It can overcount until the next cart action if stock fell;
 * the cart page always shows the reconciled figure.
 */
export const getCartCount = cache(async (): Promise<number> =>
  itemCount(await readCartCookie()),
);

/**
 * Saves the cart as it can be bought right now (sold-out lines dropped,
 * quantities clamped) and returns that view. Used when checkout refuses a
 * bag, so the shopper is never stuck with lines the page can't show.
 * Only callable from server actions and route handlers.
 */
export async function saveReconciledCart(): Promise<CartView> {
  const cart = await readCartCookie();
  const view = reconcile(
    cart,
    await getCartProducts(cart.lines.map((line) => line.slug)),
  );
  await writeCartCookie(view.cart);
  return view;
}

/**
 * Takes an order's items out of the bag once, leaving anything added since
 * checkout started. Only callable from server actions and route handlers.
 */
export async function removePurchasedFromCart(
  orderId: string,
  bought: CartLine[],
): Promise<void> {
  const store = await cookies();
  const done = (store.get(PURCHASED_COOKIE)?.value ?? "")
    .split(",")
    .filter(Boolean);
  if (done.includes(orderId)) return;

  await writeCartCookie(removePurchased(await readCartCookie(), bought));
  store.set(
    PURCHASED_COOKIE,
    [orderId, ...done].slice(0, PURCHASED_REMEMBERED).join(","),
    {
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/",
      maxAge: THIRTY_DAYS,
    },
  );
}
