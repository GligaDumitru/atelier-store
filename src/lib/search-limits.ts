/**
 * Longest storefront search query. The query is part of the search's cache
 * key, so the page cuts it to this before searching; the field enforces it
 * too. Pure, so the client search form can import it.
 */
export const MAX_SEARCH_QUERY = 100;
