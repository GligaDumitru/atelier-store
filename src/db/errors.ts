/**
 * Whether `error` (or anything in its `cause` chain, where Drizzle wraps the
 * driver's error) is a unique violation of `constraint`.
 */
export const isUniqueViolation = (
  error: unknown,
  constraint: string,
): boolean => {
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    const { code, constraint: name } = e as {
      code?: string;
      constraint?: string;
    };
    if (code === "23505" && name === constraint) return true;
  }
  return false;
};
