/**
 * Approvals (milestone C1, AGENTS.md rule 6, HANDOVER-aws §15.1): what agents and AI clients propose, people decide.
 * People only (`humanOnly`): no approve tool in MCP or Omy, ever.
 * - Who decides: anyone holding `<object>:approve` whose scope covers the record (own: their records; team: their
 *   teams' records; all), or for a proposed create, the person it was made for (own) or a teammate (team).
 * - Approvers may edit only the proposed fields (never `id`, `version` or `object`).
 * - Before running, the field snapshot taken at proposal time is compared with the record now: any difference marks
 *   the proposal `conflict` and nothing runs.
 * - The command then runs as the approver, in the same transaction, with all its checks; the audit entry names the
 *   approver plus the proposal, agent and client it came from. A command that is refused for the approver (forbidden)
 *   leaves the proposal pending for someone else; a stale version is `conflict`; other errors are `failed`.
 */
import { isTenantAdmin, can, defineCommand, fieldAccess, TerrError, type ActorContext, type CommandContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { sensitivities } from "./records.js";

type Json = Record<string, unknown>;
type ProposalRow = {
  id: string;
  principal_id: string;
  on_behalf_of_user_id: string | null;
  client_id: string | null;
  agent_id: string | null;
  command: string;
  target_object: string;
  target_id: string | null;
  arguments: Json;
  snapshot: Json;
  summary: string;
  status: string;
  decided_by: string | null;
  decided_at: Date | null;
  feedback: string | null;
  created_at: Date;
  expires_at: Date;
};
const FIXED_KEYS = new Set(["id", "version", "object"]);
const COLUMNS = `id, principal_id, on_behalf_of_user_id, client_id, agent_id, command, target_object, target_id, arguments,
  snapshot, summary, status, decided_by, decided_at, feedback, created_at, expires_at`;

async function load(db: Queryable, id: string, lock = false): Promise<ProposalRow> {
  const { rows } = await db.query<ProposalRow>(`select ${COLUMNS} from agent_proposals where id = $1${lock ? " for update" : ""}`, [id]);
  if (!rows[0]) throw new TerrError("not_found", "proposal not found");
  return rows[0];
}

async function sharesTeam(db: Queryable, actor: ActorContext, userId: string): Promise<boolean> {
  if (actor.teamIds.length === 0) return false;
  const { rows } = await db.query("select 1 from memberships where user_id = $1 and team_ids && $2::uuid[]", [userId, actor.teamIds]);
  return rows.length > 0;
}

/** May this person decide the proposal? The record must also be visible to them (RLS through readFields). */
async function canDecide(ctx: CommandContext, p: ProposalRow): Promise<boolean> {
  const { actor, db } = ctx;
  // Schema proposals (D21): schema administrators only, whatever the approve permissions say.
  if (p.command==="workflow.suggest"||p.command==="integration.suggest") return isTenantAdmin(actor);
  if (p.target_object === "schema") return can(actor, "schema", "admin") === "all";
  const scope = can(actor, p.target_object, "approve");
  if (!scope) return false;
  if (scope === "all") return true;
  if (!p.target_id) return p.principal_id === actor.userId || (scope === "team" && (await sharesTeam(db, actor, p.principal_id)));
  let rec: Json;
  try {
    rec = await ctx.readFields!(p.target_object, p.target_id, ["owner_id", "team_id"]);
  } catch {
    return false; // not visible to this person, or gone
  }
  if (rec.owner_id === actor.userId) return true;
  return scope === "team" && typeof rec.team_id === "string" && actor.teamIds.includes(rec.team_id);
}

/** Arguments and snapshot without the fields this person may not see (custom fields sit under `custom`). */
async function visibleProposal(db: Queryable, actor: ActorContext, p: ProposalRow): Promise<Json> {
  const sens = await sensitivities(db, p.target_object);
  const hidden: string[] = [];
  const show = (key: string) => {
    if (FIXED_KEYS.has(key) || fieldAccess(actor, p.target_object, key, sens[key]) !== "hidden") return true;
    hidden.push(key);
    return false;
  };
  const args = Object.fromEntries(
    Object.entries(p.arguments).flatMap(([k, v]): [string, unknown][] => {
      if (k === "custom" && v && typeof v === "object") return [[k, Object.fromEntries(Object.entries(v as Json).filter(([ck]) => show(ck)))]];
      return show(k) ? [[k, v]] : [];
    }),
  );
  const snapshot = Object.fromEntries(Object.entries(p.snapshot).filter(([k]) => show(k)));
  return { ...summaryOf(p), arguments: args, snapshot, hidden_fields: [...new Set(hidden)].sort() };
}

function summaryOf(p: ProposalRow): Json {
  return {
    id: p.id,
    summary: p.summary,
    command: p.command,
    target_object: p.target_object,
    target_id: p.target_id,
    agent_id: p.agent_id,
    client_id: p.client_id,
    for_user_id: p.on_behalf_of_user_id ?? p.principal_id,
    status: p.status,
    decided_by: p.decided_by,
    decided_at: p.decided_at,
    feedback: p.feedback,
    created_at: p.created_at,
    expires_at: p.expires_at,
  };
}

/** The proposed arguments with the approver's edits; only proposed keys may change. */
function applyEdits(args: Json, edits: Json): Json {
  const bad = Object.keys(edits).filter((k) => FIXED_KEYS.has(k) || !Object.hasOwn(args, k));
  const customEdits = edits.custom;
  if (customEdits !== undefined) {
    const proposed = (args.custom ?? {}) as Json;
    if (!customEdits || typeof customEdits !== "object") bad.push("custom");
    else bad.push(...Object.keys(customEdits as Json).filter((k) => !Object.hasOwn(proposed, k)).map((k) => `custom.${k}`));
  }
  if (bad.length > 0) throw new TerrError("validation_failed", "approvers may edit only the proposed fields", bad);
  const merged = { ...args, ...edits };
  if (customEdits !== undefined) merged.custom = { ...(args.custom as Json), ...(customEdits as Json) };
  return merged;
}

async function decide(db: Queryable, id: string, status: string, by: string | null, feedback: string | null): Promise<void> {
  await db.query("update agent_proposals set status = $2, decided_by = $3, decided_at = now(), feedback = $4 where id = $1", [id, status, by, feedback]);
}

async function pendingOrExpired(db: Queryable, p: ProposalRow): Promise<"pending" | "expired"> {
  if (p.status !== "pending") throw new TerrError("conflict", `proposal is already ${p.status}`);
  if (p.expires_at.getTime() > Date.now()) return "pending";
  await decide(db, p.id, "expired", null, null);
  return "expired";
}

const idInput = z.object({ id: z.uuid() }).strict();

export function proposalCommands(): CommandDefinition[] {
  const list = defineCommand({
    name: "proposal.list",
    objectType: "proposal",
    kind: "read",
    rbacAction: "read",
    humanOnly: true,
    authorizedInHandler: true,
    defaultPolicy: "auto",
    input: z
      .object({ status: z.enum(["pending", "executed", "rejected", "conflict", "failed", "expired"]).default("pending"), limit: z.int().min(1).max(200).default(50) })
      .strict(),
    handler: async (ctx, i) => {
      const { rows } = await ctx.db.query<ProposalRow>(`select ${COLUMNS} from agent_proposals where status = $1 order by created_at desc, id limit 200`, [i.status]);
      const items: Json[] = [];
      for (const p of rows) {
        const mine = (p.on_behalf_of_user_id ?? p.principal_id) === ctx.actor.userId;
        const decidable = await canDecide(ctx, p);
        if (mine || decidable) items.push({ ...summaryOf(p), can_decide: decidable && p.status === "pending" });
        if (items.length >= i.limit) break;
      }
      return { items };
    },
  });

  const get = defineCommand({
    name: "proposal.get",
    objectType: "proposal",
    kind: "read",
    rbacAction: "read",
    humanOnly: true,
    authorizedInHandler: true,
    defaultPolicy: "auto",
    input: idInput,
    handler: async (ctx, i) => {
      const p = await load(ctx.db, i.id);
      const decidable = await canDecide(ctx, p);
      if (!decidable && (p.on_behalf_of_user_id ?? p.principal_id) !== ctx.actor.userId) throw new TerrError("not_found", "proposal not found");
      return { ...(await visibleProposal(ctx.db, ctx.actor, p)), can_decide: decidable && p.status === "pending" };
    },
  });

  const approve = defineCommand({
    name: "proposal.approve",
    objectType: "proposal",
    kind: "update",
    rbacAction: "read",
    humanOnly: true,
    authorizedInHandler: true,
    defaultPolicy: "auto",
    input: z.object({ id: z.uuid(), edits: z.record(z.string(), z.unknown()).optional(), feedback: z.string().trim().max(2000).optional() }).strict(),
    auditInput: (i: { id: string; edits?: Json }) => ({ id: i.id, edited: Object.keys(i.edits ?? {}).sort() }),
    auditResult: (r: { id: string; status: string }) => ({ id: r.id, status: r.status }),
    event: "proposal.decided",
    eventPayload: (r: { id: string; status: string }) => ({ id: r.id, status: r.status }),
    handler: async (ctx, i) => {
      const { actor, db } = ctx;
      const p = await load(db, i.id, true);
      if ((await pendingOrExpired(db, p)) === "expired") return { id: p.id, status: "expired" };
      if (!(await canDecide(ctx, p))) throw new TerrError("forbidden", `may not approve proposals on this ${p.target_object}`);
      const input = applyEdits(p.arguments, i.edits ?? {});
      const feedback = i.feedback ?? null;

      // Changed since it was proposed? Then nothing runs.
      const keys = Object.keys(p.snapshot);
      if (p.target_id && keys.length > 0) {
        let current: Json | null;
        try {
          current = await ctx.readFields!(p.target_object, p.target_id, keys);
        } catch {
          current = null; // deleted meanwhile
        }
        const changed = current ? keys.filter((k) => JSON.stringify(p.snapshot[k]) !== JSON.stringify(current![k])) : keys;
        if (changed.length > 0) {
          await decide(db, p.id, "conflict", actor.userId, feedback);
          return { id: p.id, status: "conflict", changed_fields: changed };
        }
      }

      await db.query("savepoint proposal_run");
      try {
        const result = await ctx.run!(p.command, input, {
          proposalId: p.id,
          ...(p.agent_id ? { agentId: p.agent_id } : {}),
          ...(p.client_id ? { clientId: p.client_id } : {}),
        });
        await db.query("release savepoint proposal_run");
        await decide(db, p.id, "executed", actor.userId, feedback);
        return { id: p.id, status: "executed", result };
      } catch (err) {
        await db.query("rollback to savepoint proposal_run");
        if (!(err instanceof TerrError) || err.code === "forbidden") throw err;
        const status = err.code === "conflict" ? "conflict" : "failed";
        await decide(db, p.id, status, actor.userId, feedback ?? err.message);
        return { id: p.id, status, error: err.message };
      }
    },
  });

  const reject = defineCommand({
    name: "proposal.reject",
    objectType: "proposal",
    kind: "update",
    rbacAction: "read",
    humanOnly: true,
    authorizedInHandler: true,
    defaultPolicy: "auto",
    input: z.object({ id: z.uuid(), feedback: z.string().trim().max(2000).optional() }).strict(),
    auditInput: (i: { id: string }) => ({ id: i.id }),
    event: "proposal.decided",
    eventPayload: (r: { id: string; status: string }) => ({ id: r.id, status: r.status }),
    handler: async (ctx, i) => {
      const p = await load(ctx.db, i.id, true);
      if ((await pendingOrExpired(ctx.db, p)) === "expired") return { id: p.id, status: "expired" };
      if (!(await canDecide(ctx, p))) throw new TerrError("forbidden", `may not reject proposals on this ${p.target_object}`);
      await decide(ctx.db, p.id, "rejected", ctx.actor.userId, i.feedback ?? null);
      return { id: p.id, status: "rejected" };
    },
  });

  return [list, get, approve, reject];
}
