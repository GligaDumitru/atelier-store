"use client";

import Form from "next/form";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { CloseIcon, SearchIcon } from "@/components/icons";
import { MAX_SEARCH_QUERY } from "@/lib/search-limits";

/** Wait this long after the last keystroke before searching. */
const DEBOUNCE_MS = 300;

/**
 * The search field. Without JavaScript it is a plain GET form to `/search`;
 * with it, results update as the shopper types. Typing replaces the history
 * entry rather than pushing one per keystroke, and a new query drops the
 * department filter (its counts no longer apply) but keeps the sort.
 */
export function SearchForm() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get("q") ?? "";
  const sort = searchParams.get("sort");

  const [value, setValue] = useState(urlQuery);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Follow the URL when it changes from outside the field — back/forward, or
  // a suggestion link — without clobbering what the shopper is typing.
  const [syncedQuery, setSyncedQuery] = useState(urlQuery);
  if (urlQuery !== syncedQuery) {
    setSyncedQuery(urlQuery);
    if (urlQuery.trim() !== value.trim()) setValue(urlQuery);
  }

  // Land in the field when arriving with nothing searched yet.
  useEffect(() => {
    if (!urlQuery) inputRef.current?.focus();
    // Only on mount: refocusing on every empty query would steal focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  const navigate = (query: string) => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (sort) params.set("sort", sort);
    const search = params.toString();
    startTransition(() => {
      router.replace(search ? `${pathname}?${search}` : pathname, {
        scroll: false,
      });
    });
  };

  const onChange = (next: string) => {
    setValue(next);
    clearTimeout(timer.current);
    if (next.trim() === urlQuery.trim()) return;
    timer.current = setTimeout(() => navigate(next), DEBOUNCE_MS);
  };

  return (
    <Form
      action="/search"
      role="search"
      className="relative flex items-center border-b border-ink"
      onSubmit={() => clearTimeout(timer.current)}
    >
      <label htmlFor="search-query" className="sr-only">
        Search the Atelier
      </label>
      <span className="pointer-events-none absolute left-0 text-ink">
        <SearchIcon />
      </span>
      <input
        ref={inputRef}
        id="search-query"
        name="q"
        maxLength={MAX_SEARCH_QUERY}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.preventDefault();
            onChange("");
          }
        }}
        placeholder="Search bags, knitwear, leather…"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        className="search-input"
      />
      {sort && <input type="hidden" name="sort" value={sort} />}
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          className="absolute right-0 inline-flex size-10 cursor-pointer items-center justify-center text-muted transition-colors hover:text-ink"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <CloseIcon />
        </button>
      )}
      <span role="status" className="sr-only">
        {pending ? "Searching" : ""}
      </span>
      <span
        aria-hidden="true"
        data-pending={pending || undefined}
        className="search-progress"
      />
    </Form>
  );
}

/** Static stand-in while the URL-aware field hydrates. Same box, same size. */
export function SearchFormFallback() {
  return (
    <form
      action="/search"
      role="search"
      className="relative flex items-center border-b border-ink"
    >
      <label htmlFor="search-query" className="sr-only">
        Search the Atelier
      </label>
      <span className="pointer-events-none absolute left-0 text-ink">
        <SearchIcon />
      </span>
      <input
        id="search-query"
        name="q"
        maxLength={MAX_SEARCH_QUERY}
        type="search"
        placeholder="Search bags, knitwear, leather…"
        autoComplete="off"
        className="search-input"
      />
    </form>
  );
}
