import { getCartCount } from "@/lib/cart";

/**
 * Item count on the header's bag icon. Reads the cart cookie, so it is the
 * one request-time hole in an otherwise static header; wrap it in Suspense.
 */
export async function CartCount() {
  const count = await getCartCount();
  if (count === 0) return null;

  return (
    <>
      <span
        aria-hidden="true"
        className="absolute top-1 right-0 inline-flex min-w-4 items-center justify-center rounded-full bg-ink px-1 text-micro font-medium text-paper tabular-nums"
      >
        {count > 99 ? "99+" : count}
      </span>
      <span className="sr-only">
        , {count} {count === 1 ? "item" : "items"}
      </span>
    </>
  );
}
