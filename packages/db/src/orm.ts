import type { Queryable } from "@terr/core";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as schema from "./schema.js";

export type Orm = NodePgDatabase<typeof schema>;

/**
 * Typed queries on the SAME connection a command or `withActor` transaction already holds, so they run with
 * its RLS context and commit with it. Never pass a pool here: a pool would hand Drizzle a different
 * connection without `app.tenant_id`, and forced RLS would (correctly) return nothing.
 */
export function orm(db: Queryable | PoolClient): Orm {
  if (typeof (db as PoolClient).release !== "function") {
    throw new TypeError("orm() needs the transaction's pg client (from withActor / runCommand), not a pool or a fake");
  }
  return drizzle({ client: db as PoolClient, schema });
}

export { schema };
