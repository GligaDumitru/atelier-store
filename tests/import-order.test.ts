// Pins the import order from spec 0002 (AC-13) by running Prettier with the
// repo's own .prettierrc.json on a scrambled fixture: Node built ins, then
// packages, then `@/` aliases, then relative paths (`../` before `./`), with
// no blank lines between groups, inline `type`, side effect imports as walls,
// and no import ever dropped.

import { format, resolveConfig } from "prettier";
import { describe, expect, it } from "vitest";

async function formatTs(source: string): Promise<string> {
  const config = await resolveConfig("src/fixture.ts", { editorconfig: true });
  expect(config?.importOrder).toBeDefined();
  return format(source, { ...config, filepath: "src/fixture.ts" });
}

/** Every module specifier in the source, sorted, with duplicates kept. */
function specifiers(source: string): string[] {
  return [...source.matchAll(/(?:from|import)\s+"([^"]+)"/g)]
    .map((match) => match[1])
    .sort();
}

const scrambled = `import { b } from "./sibling";
import { readFileSync } from "node:fs";
import { cart } from "@/lib/cart";
import { a } from "../parent";
import { z } from "zod";
import path from "path";
import { Button } from "@/components/button";
import Link from "next/link";
import type { Product } from "@/lib/catalogue";
import { getProduct } from "@/lib/catalogue";

export const used = [b, readFileSync, cart, a, z, path, Button, Link, getProduct];
export type Used = Product;
`;

describe("import order", () => {
  it("sorts into built ins, packages, aliases, relative", async () => {
    const output = await formatTs(scrambled);
    expect(output).toBe(`import { readFileSync } from "node:fs";
import path from "path";
import Link from "next/link";
import { z } from "zod";
import { Button } from "@/components/button";
import { cart } from "@/lib/cart";
import { getProduct, type Product } from "@/lib/catalogue";
import { a } from "../parent";
import { b } from "./sibling";

export const used = [
  b,
  readFileSync,
  cart,
  a,
  z,
  path,
  Button,
  Link,
  getProduct,
];
export type Used = Product;
`);
  });

  it("never drops an import", async () => {
    const output = await formatTs(scrambled);
    // The merged type and value import from one module counts once.
    const expected = [...new Set(specifiers(scrambled))].sort();
    expect([...new Set(specifiers(output))].sort()).toEqual(expected);
    expect(specifiers(output)).toHaveLength(expected.length);
  });

  it("treats a side effect import as a wall", async () => {
    const output = await formatTs(`import { z } from "zod";
import { a } from "./a";
import "server-only";
import { cart } from "@/lib/cart";
import { readFileSync } from "node:fs";

export const used = [z, a, cart, readFileSync];
`);
    expect(output).toBe(`import { z } from "zod";
import { a } from "./a";
import "server-only";
import { readFileSync } from "node:fs";
import { cart } from "@/lib/cart";

export const used = [z, a, cart, readFileSync];
`);
  });

  it("keeps directives first", async () => {
    const output = await formatTs(`"use client";

import { b } from "./b";
import { useState } from "react";

export const used = [b, useState];
`);
    expect(output).toBe(`"use client";

import { useState } from "react";
import { b } from "./b";

export const used = [b, useState];
`);
  });
});
