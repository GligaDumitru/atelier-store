"use client";

import { useState } from "react";

/**
 * A `role="status"` region that stays mounted and only changes its text.
 * Screen readers announce changes *inside* an existing live region, not a
 * region inserted together with its text, so never remount this (no `key`).
 *
 * `at` identifies each result. When the same message comes back twice in a
 * row the text would not change and nothing would be read, so a trailing
 * no-break space is toggled per result to make it a fresh change.
 */
export function LiveStatus({
  message,
  at,
  className,
}: {
  message: string;
  at: number;
  className?: string;
}) {
  const [seenAt, setSeenAt] = useState(at);
  const [flip, setFlip] = useState(false);
  if (at !== seenAt) {
    setSeenAt(at);
    setFlip((value) => !value);
  }

  return (
    <p role="status" className={className}>
      {message}
      {message && flip ? " " : ""}
    </p>
  );
}
