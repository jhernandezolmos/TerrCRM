import type { ActorContext } from "@terr/core";
import type { Pool, PoolClient } from "pg";

/**
 * Run fn in one transaction with the RLS context set via set_config(..., true) (transaction-local).
 * Without this, forced RLS returns no rows: deny by default.
 */
export async function withActor<T>(pool: Pool, actor: ActorContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.actor_type', $3, true),
              set_config('app.team_ids', $4, true)`,
      [actor.tenantId, actor.userId ?? "", actor.actorType, `{${actor.teamIds.join(",")}}`],
    );
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
