/** Where a signed-in shopper lands when no (valid) destination was asked for. */
export const DEFAULT_AFTER_SIGN_IN = "/account";

/**
 * A `?next=` value is attacker-controlled, so only same-site relative paths
 * survive. `//host` and `/\host` are protocol-relative to browsers, and
 * anything with a scheme (`https:`, `javascript:`) is off-site by definition.
 */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith("/")) return DEFAULT_AFTER_SIGN_IN;
  if (value.startsWith("//") || value.startsWith("/\\")) {
    return DEFAULT_AFTER_SIGN_IN;
  }
  // Control characters (tab, newline) are stripped by URL parsers and can
  // turn "/\t/evil.com" into "//evil.com".
  if (/[\u0000-\u001f\u007f]/.test(value)) return DEFAULT_AFTER_SIGN_IN;
  return value;
}

/** The sign-in URL that returns the shopper to `next` afterwards. */
export const signInHref = (next: string) =>
  `/sign-in?next=${encodeURIComponent(next)}`;
