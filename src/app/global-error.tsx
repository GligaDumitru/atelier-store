"use client";

import { ErrorView } from "@/components/error-view";
import { htmlClassName } from "./fonts";
import "./globals.css";

/**
 * An error in the root layout itself. This replaces the root layout, so it
 * brings its own document, fonts and styles.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <html lang="en" className={htmlClassName}>
      <body className="flex min-h-full flex-col">
        <title>Something went wrong · Atelier Store</title>
        <ErrorView error={error} retry={retry} />
      </body>
    </html>
  );
}
