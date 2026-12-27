import type { PgDatabase } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export class DbNotConfiguredError extends Error {
  constructor() {
    super("DATABASE_URL is not set.");
    this.name = "DbNotConfiguredError";
  }
}

/** Works for the node-postgres driver and for the PGlite test driver. */
export type Db = PgDatabase<any, typeof schema>;

export function createDb(url: string | undefined = process.env.DATABASE_URL): Db {
  if (!url) {
    throw new DbNotConfiguredError();
  }
  const pool = new Pool({ connectionString: url, max: 5 });
  return drizzle(pool, { schema });
}

const globalForDb = globalThis as unknown as { __twiggyDb?: Db };

/** Shared pool for route handlers. Reused across hot reloads and warm serverless calls. */
export function getDb(): Db {
  if (globalForDb.__twiggyDb) return globalForDb.__twiggyDb;
  const db = createDb(process.env.DATABASE_URL);
  globalForDb.__twiggyDb = db;
  return db;
}
