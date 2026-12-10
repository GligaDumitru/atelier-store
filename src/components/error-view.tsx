"use client";

import * as Sentry from "@sentry/nextjs";
import Link from "next/link";
import { useEffect } from "react";

/**
 * The branded body of `error.tsx` and `global-error.tsx` (spec 0003, AC-2 and
 * AC-3). It never shows the error's message or stack, only Next's digest as a
 * reference code.
 *
 * It reports browser errors itself. An error caught by these boundaries never
 * reaches the browser SDK's global handlers: in production Next's
 * `onCaughtError` only passes it to `console.error`. A server error arrives
 * with a digest and `onRequestError` already reported it, so only errors
 * without one are sent, which keeps one event per error. With reporting off
 * (local dev, no DSN) there is no Sentry client and this sends nothing.
 *
 * It sits inside client error boundaries, so it can't render the server
 * `SiteHeader`; a plain wordmark links home instead.
 */
export function ErrorView({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const digest =
    error instanceof Error && "digest" in error && error.digest
      ? String(error.digest)
      : undefined;

  useEffect(() => {
    if (!digest) Sentry.captureException(error);
  }, [error, digest]);

  return (
    <>
      <header className="border-b bg-paper">
        <div className="container flex h-header items-center justify-center">
          <Link
            href="/"
            aria-label="Atelier Store, home"
            className="font-display text-xl uppercase md:text-2xl"
            style={{ letterSpacing: "0.32em", paddingLeft: "0.32em" }}
          >
            Atelier
          </Link>
        </div>
      </header>
      <main className="flex-1">
        <section
          className="container py-16 lg:py-24"
          aria-labelledby="error-title"
        >
          <div className="mx-auto flex max-w-md flex-col gap-6">
            <h1 id="error-title" className="display font-display">
              Something went wrong on our side
            </h1>
            <p className="text-sm">
              Please try again. If you were checking out, you were not charged
              twice and your bag is still saved.
            </p>
            {digest && (
              <p className="font-mono text-xs text-muted">
                Reference: {digest}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => retry()}
              >
                Try again
              </button>
              <Link href="/" className="btn btn-secondary">
                Go home
              </Link>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
