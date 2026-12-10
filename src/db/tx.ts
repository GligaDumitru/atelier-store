// Interactive transactions. The app's main client (`./index`) uses the Neon
// HTTP driver, which cannot hold a transaction open across statements, so
// code that must read-then-write atomically (reserving stock, releasing it)
// runs through here on the WebSocket driver instead.
//
// A Pool is created per call and closed afterwards: serverless instances must
// not keep WebSocket connections open between requests. Node 22+ provides a
// global WebSocket, so no `ws` package is needed.

import "server-only";
import { Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

type Database = NeonDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function withTransaction<T>(
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");

  const pool = new Pool({ connectionString });
  try {
    return await drizzle(pool, { schema }).transaction(fn);
  } finally {
    await pool.end();
  }
}
