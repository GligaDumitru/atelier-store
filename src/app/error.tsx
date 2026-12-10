"use client";

import { ErrorView } from "@/components/error-view";

/** Any error thrown while rendering a page below the root layout. */
export default function Error({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return <ErrorView error={error} retry={retry} />;
}
