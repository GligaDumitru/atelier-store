// Shared by the storefront search (catalogue.ts) and the admin lists
// (admin.ts). Pure, unit-tested through tests/admin-core.test.ts.

/** Escapes `LIKE` wildcards so a search for "50%" is literal. */
export const toContainsPattern = (term: string) =>
  `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
