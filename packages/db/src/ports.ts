import {
  appendEntry,
  executeCommand,
  TerrError,
  uuidv7,
  verifyChain,
  type ActorContext,
  type AuditEntry,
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
import { loadFieldSensitivities } from "./access.js";
import { withActor } from "./context.js";

/** Object type (as in command definitions) -> table. Grows with milestone B's objects. */
export const OBJECT_TABLES: Readonly<Record<string, string>> = { account: "accounts", contact: "contacts", deal: "deals", activity: "activities", task: "tasks" };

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

    fieldSensitivities: (objectType) => loadFieldSensitivities(db, objectType),

    async resolvePolicy(def: CommandDefinition, actor: ActorContext): Promise<WritePolicy> {
      // Humans and the system act directly; their access is checked by RBAC and RLS.
      if (actor.actorType === "user" || actor.actorType === "system") return "auto";
      if (def.defaultPolicy === "propose") return "propose";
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
        },
        command: entry.command,
        objectType: entry.objectType,
        data: toJson({ input: entry.input, result: entry.result }),
      });
      await db.query(
        `insert into audit_log (tenant_id, seq, at, user_id, actor_type, client_id, agent_id, proposal_id,
           command, object_type, data, prev_hash, hash)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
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

interface AuditRow extends Record<string, unknown> {
  tenant_id: string;
  seq: string;
  at: Date;
  user_id: string | null;
  actor_type: string;
  client_id: string | null;
  agent_id: string | null;
  proposal_id: string | null;
  command: string;
  object_type: string;
  data: unknown;
  prev_hash: string;
  hash: string;
}

/** Re-hashes a tenant's whole audit chain. Run as terr_system (explicit policy) or inside the tenant's context. */
export async function verifyAuditChain(db: Queryable, tenantId: string): Promise<VerifyResult> {
  const { rows } = await db.query<AuditRow>("select * from audit_log where tenant_id = $1 order by seq", [tenantId]);
  const entries: AuditEntry[] = rows.map((r) => ({
    tenantId: r.tenant_id,
    seq: Number(r.seq),
    at: r.at.toISOString(),
    actor: {
      userId: r.user_id,
      actorType: r.actor_type,
      clientId: r.client_id ?? undefined,
      agentId: r.agent_id ?? undefined,
      proposalId: r.proposal_id ?? undefined,
    },
    command: r.command,
    objectType: r.object_type,
    data: r.data,
    prevHash: r.prev_hash,
    hash: r.hash,
  }));
  return verifyChain(entries);
}
