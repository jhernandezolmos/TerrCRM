import { isExternalChannel, type ActorContext, type Queryable } from "@terr/core";
import type { Pool, PoolClient } from "pg";

/** Postgres text[] literal for permission strings (`object:action:scope`, [a-z0-9_*:] only). */
function permArray(perms: Iterable<string>): string {
  const items = [...perms];
  for (const p of items) if (!/^[a-z0-9_*]+:[a-z]+:[a-z]+$/.test(p)) throw new Error(`invalid permission: ${p}`);
  return `{${items.join(",")}}`;
}

/** Postgres text[] literal for object api_names ([a-z0-9_] only). */
function objectArray(objects: string[]): string {
  for (const o of objects) if (!/^[a-z][a-z0-9_]*$/.test(o)) throw new Error(`invalid object: ${o}`);
  return `{${objects.join(",")}}`;
}

/**
 * Run fn in one transaction with the RLS context set via set_config(..., true) (transaction-local).
 * Without this, forced RLS returns no rows: deny by default. app.perms / app.limit let the record policies
 * (0006) enforce object permissions and scopes; an AI caller's limit caps its user's rights in SQL too.
 */
export interface WithActorOptions {
  /** Roll back instead of committing (dry runs: everything runs, nothing stays). */
  rollback?: boolean;
}

export async function withActor<T>(pool: Pool, actor: ActorContext, fn: (client: PoolClient) => Promise<T>, opts: WithActorOptions = {}): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await setActorContext(client, actor);
    const result = await fn(client);
    await client.query(opts.rollback ? "rollback" : "commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(()=>{});
    throw err;
  } finally {
    client.release();
  }
}

export async function setActorContext(client: Queryable, actor: ActorContext) {
    await client.query(
      `select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.actor_type', $3, true),
              set_config('app.team_ids', $4, true), set_config('app.perms', $5, true), set_config('app.limit', $6, true),
              set_config('app.channel', $7, true), set_config('app.ai_denied', $8, true), set_config('app.ai_scope', $9, true),
              set_config('app.workflow_id', $10, true), set_config('app.workflow_run_id', $11, true),
              set_config('app.integration_id', $12, true), set_config('app.integration_run_id', $13, true)`,
      [
        actor.tenantId,
        actor.userId ?? "",
        actor.actorType,
        `{${actor.teamIds.join(",")}}`,
        permArray(actor.permissions),
        actor.limit ? permArray(actor.limit) : "",
        isExternalChannel(actor) ? "external" : "ui",
        // Objects the tenant keeps from AI (D31): the RLS backstop hides their rows on the external channel.
        objectArray([...(actor.aiPolicy?.objects ?? new Map())].filter(([, a]) => a === "none").map(([o]) => o)),
        // A connection's record scope (D35); people in the UI and Omy: all (their own rights decide).
        isExternalChannel(actor) ? (actor.aiPolicy?.recordScope ?? "all") : "all",
        actor.workflow?.id ?? "", actor.workflow?.runId ?? "",
        actor.integration?.id ?? "", actor.integration?.runId ?? "",
      ],
    );
}
