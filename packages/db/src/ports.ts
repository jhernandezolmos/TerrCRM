import {
  appendEntry,
  auditEntryFromRow,
  executeCommand,
  TerrError,
  uuidv7,
  verifyChain,
  type ActorContext,
  type CommandDefinition,
  type CommandOutcome,
  type CommandPorts,
  type CommandRegistry,
  type CommandServices,
  type ExecuteOptions,
  type ProposalDraft,
  type Queryable,
  type VerifyResult,
  type WritePolicy,
} from "@terr/core";
import type { Pool } from "pg";
import { actorInTransaction, loadFieldSensitivities } from "./access.js";
import { setActorContext, withActor } from "./context.js";

/** Object type (as in command definitions) -> table. Grows with milestone B's objects. */
export const OBJECT_TABLES: Readonly<Record<string, string>> = { account: "accounts", contact: "contacts", deal: "deals", activity: "activities", task: "tasks", page: "pages" };

/** Initial default, not a measured value: proposals nobody decides on expire after this many days. */
export const DEFAULT_PROPOSAL_TTL_DAYS = 7;

export interface PgPortsOptions {
  objectTables?: Readonly<Record<string, string>>;
  proposalTtlDays?: number;
  /** Handed to handlers (e.g. the query embedder for semantic search). */
  services?: CommandServices;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;

/** Values go through JSON once so what is hashed is exactly what jsonb stores (Dates -> ISO strings). */
function toJson(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

/**
 * Postgres implementation of the command layer's side effects, bound to ONE transaction whose
 * RLS context is already set (see `runCommand`). Handler writes, audit entry, outbox event and
 * proposal commit or roll back together.
 */
export function pgCommandPorts(db: Queryable, opts: PgPortsOptions = {}): CommandPorts {
  const tables = opts.objectTables ?? OBJECT_TABLES;
  const ttlDays = opts.proposalTtlDays ?? DEFAULT_PROPOSAL_TTL_DAYS;

  return {
    db,
    ...(opts.services ? { services: opts.services } : {}),

    async previewMember(tenantId, userId, work) {
      await db.query("savepoint member_preview");
      try {
        const base: ActorContext = { tenantId, userId, actorType: "user", teamIds: [], permissions: new Set() };
        await setActorContext(db, base);
        const actor = await actorInTransaction(db, {tenantId, userId}, base);
        if (!actor || actor.readOnly) throw new TerrError("forbidden", "Choose an active member of this workspace.");
        await setActorContext(db, actor);
        return await work(actor);
      } finally {
        await db.query("rollback to savepoint member_preview");
        await db.query("release savepoint member_preview");
      }
    },
    fieldSensitivities: (objectType) => loadFieldSensitivities(db, objectType),

    async resolvePolicy(def: CommandDefinition, actor: ActorContext): Promise<WritePolicy> {
      // Humans and the system act directly; their access is checked by RBAC and RLS.
      if ((actor.actorType === "user" && !actor.pageId) || actor.actorType === "system") return "auto";
      // Page writes keep the viewer's rights and must still follow tenant proposal policies.
      if (def.objectType === "page" && actor.actorType !== "user") return "propose";
      // MCP clients and API tokens propose every write (AGENTS.md rule 7, D33), unless the person gave this
      // connection direct writes and the tenant allows them (D39). Such a connection skips the commands' default
      // ("agents propose") but not the tenant's own rules: a command listed in command_policies is still proposed.
      const external = actor.actorType === "oauth_client" || actor.actorType === "api_token";
      if (external && actor.directWrites !== true) return "propose";
      if (!external && !actor.pageId && def.defaultPolicy === "propose") return "propose";
      const { rows } = await db.query(
        "select 1 from command_policies where command = $1 or command = '*' limit 1",
        [def.name],
      );
      return rows.length > 0 ? "propose" : "auto";
    },

    async readFields(objectType, targetId, fields) {
      // Custom objects (D19) keep their records in `records`, filtered by object.
      const custom = !tables[objectType] && (await db.query("select 1 from object_definitions where api_name = $1 and is_custom", [objectType])).rows.length > 0;
      const table = tables[objectType] ?? (custom ? "records" : undefined);
      if (!table) throw new TerrError("validation_failed", `no table for object type ${objectType}`);
      const bad = fields.filter((f) => !IDENT.test(f));
      if (bad.length > 0) throw new TerrError("validation_failed", "invalid field name", bad);
      const cols = new Set(
        (
          await db.query<{ column_name: string }>(
            "select column_name from information_schema.columns where table_schema = current_schema() and table_name = $1",
            [table],
          )
        ).rows.map((r) => r.column_name),
      );
      // Standard fields are columns; anything else is a custom field in the `custom` jsonb.
      // Identifiers are checked against IDENT and the table's real columns; custom keys are bound parameters.
      const select = fields.map((f, i) => (cols.has(f) ? `"${f}" as "f${i}"` : `custom -> ($2::text[])[${i + 1}] as "f${i}"`));
      const params: unknown[] = [targetId, fields];
      const objectFilter = custom ? ` and object_type = $${params.push(objectType)}` : "";
      const { rows } = await db.query(
        `select ${select.join(", ")} from "${table}" where id = $1 and deleted_at is null and $2::text[] is not null${objectFilter}`,
        params,
      );
      const row = rows[0];
      if (!row) throw new TerrError("not_found", `${objectType} not found`);
      return Object.fromEntries(fields.map((f, i) => [f, toJson(row[`f${i}`])]));
    },

    async createProposal(actor, draft: ProposalDraft) {
      if (!actor.userId) throw new TerrError("forbidden", "a proposal needs the user it is made for");
      const id = uuidv7();
      await db.query(
        `insert into agent_proposals (tenant_id, id, principal_id, on_behalf_of_user_id, client_id, agent_id,
           command, target_object, target_id, arguments, snapshot, summary, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now() + make_interval(days => $13))`,
        [
          actor.tenantId,
          id,
          actor.userId,
          actor.actorType === "user" ? null : actor.userId,
          actor.clientId ?? null,
          actor.agentId ?? null,
          draft.command,
          draft.objectType,
          draft.targetId,
          JSON.stringify(toJson(draft.arguments)),
          JSON.stringify(toJson(draft.snapshot)),
          draft.summary,
          ttlDays,
        ],
      );
      return { proposalId: id };
    },

    async appendAudit(actor, entry) {
      // One writer per tenant chain at a time; the lock ends with the transaction.
      await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`audit:${actor.tenantId}`]);
      const head = (
        await db.query<{ seq: string; hash: string }>(
          "select seq, hash from audit_log where tenant_id = $1 order by seq desc limit 1",
          [actor.tenantId],
        )
      ).rows[0];
      const next = appendEntry(head ? { seq: Number(head.seq), hash: head.hash } : null, {
        tenantId: actor.tenantId,
        at: new Date().toISOString(),
        actor: {
          userId: actor.userId,
          actorType: actor.actorType,
          clientId: actor.clientId,
          agentId: actor.agentId,
          proposalId: actor.proposalId,
          workflowId: actor.workflow?.id, workflowVersion: actor.workflow?.version, workflowRunId: actor.workflow?.runId,
          integrationId: actor.integration?.id, integrationRunId: actor.integration?.runId,
        },
        command: entry.command,
        objectType: entry.objectType,
        data: toJson({ input: entry.input, result: entry.result }),
      });
      await db.query(
        `insert into audit_log (tenant_id, seq, at, user_id, actor_type, client_id, agent_id, proposal_id,
           command, object_type, data, prev_hash, hash, hash_version, data_sha256,
           workflow_id, workflow_version, workflow_run_id, integration_id, integration_run_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [
          next.tenantId,
          next.seq,
          next.at,
          next.actor.userId,
          next.actor.actorType,
          next.actor.clientId ?? null,
          next.actor.agentId ?? null,
          next.actor.proposalId ?? null,
          next.command,
          next.objectType,
          JSON.stringify(next.data),
          next.prevHash,
          next.hash,
          next.version,
          next.dataSha256,
          next.actor.workflowId, next.actor.workflowVersion, next.actor.workflowRunId,
          next.actor.integrationId, next.actor.integrationRunId,
        ],
      );
    },

    async emitEvent(actor, event) {
      await db.query("insert into outbox (tenant_id, id, type, payload) values ($1, $2, $3, $4)", [
        actor.tenantId,
        uuidv7(),
        event.type,
        JSON.stringify(toJson(event.payload)),
      ]);
    },
  };
}

/** Runs a command in one RLS-scoped transaction with the Postgres ports. The entry point for REST, MCP and Omy. */
export async function runCommand(
  pool: Pool,
  registry: CommandRegistry,
  actor: ActorContext,
  name: string,
  input: unknown,
  opts: ExecuteOptions = {},
  portOpts: PgPortsOptions = {},
): Promise<CommandOutcome> {
  return withActor(pool, actor, (client) => executeCommand(registry, pgCommandPorts(client, portOpts), actor, name, input, opts));
}

/** Re-hashes a tenant's whole audit chain. Run as terr_system (explicit policy) or inside the tenant's context. */
export async function verifyAuditChain(db: Queryable, tenantId: string): Promise<VerifyResult> {
  const { rows } = await db.query<Record<string, unknown>>("select * from audit_log where tenant_id = $1 order by seq", [tenantId]);
  return verifyChain(rows.map(auditEntryFromRow));
}

/** Every tenant's chain, one at a time. Run as terr_system. No tenants visible is an error, not a pass. */
export async function verifyAllAuditChains(db: Queryable): Promise<Record<string, VerifyResult>> {
  const { rows } = await db.query<{ id: string }>("select id from tenants order by id");
  if (rows.length === 0) throw new Error("no tenants visible: nothing was verified");
  const results: Record<string, VerifyResult> = {};
  for (const { id } of rows) results[id] = await verifyAuditChain(db, id);
  return results;
}
