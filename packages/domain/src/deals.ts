/**
 * Deals (opportunities), docs/domain-model.md §4.4 with D15: every deal belongs to an account; the stage decides
 * the status (open / won / lost) and may require fields; every stage change is recorded in deal_stage_history
 * (database trigger, so no path skips it); deal_contacts lists the buying committee with a role.
 * The stage moves only through `deal.change_stage`, never through `deal.update`.
 */
import { can, defineCommand, fieldAccess, TerrError, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { checkRecordType } from "./record-types.js";
import { mapDbError, sensitivities, visibleFields, type RecordSpec, type Row } from "./records.js";

const text = (max = 500) => z.string().trim().min(1).max(max);
const money = z.union([z.number().nonnegative(), z.string().regex(/^\d{1,16}(\.\d{1,2})?$/)]).transform(String);
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "ISO 4217");

export const DEAL_CONTACT_ROLES = ["decision_maker", "champion", "user", "other"] as const;

interface Stage {
  id: string;
  pipeline_id: string;
  kind: "open" | "won" | "lost";
  probability: number;
  required_fields: string[];
}

async function stageOf(db: Queryable, stageId: string): Promise<Stage> {
  const { rows } = await db.query<Stage & Record<string, unknown>>(
    "select id, pipeline_id, kind, probability, required_fields from pipeline_stages where id = $1",
    [stageId],
  );
  if (!rows[0]) throw new TerrError("validation_failed", "stage not found");
  return rows[0];
}

/** Fields the stage requires that the deal (after the change) leaves empty. Custom fields live in `custom`. */
export function missingRequired(stage: Pick<Stage, "required_fields">, deal: Record<string, unknown>): string[] {
  const custom = (deal.custom ?? {}) as Record<string, unknown>;
  return stage.required_fields.filter((f) => {
    const v = f in deal ? deal[f] : custom[f];
    return v === undefined || v === null || v === "";
  });
}

export const dealSpec: RecordSpec = {
  objectType: "deal",
  table: "deals",
  fields: {
    name: text(300),
    account_id: z.uuid(),
    amount: money,
    currency,
    close_date: z.iso.date(),
    probability: z.int().min(0).max(100),
    lost_reason: text(200),
    next_step: text(500),
    next_step_date: z.iso.date(),
    description: text(10_000),
  },
  createOnly: { pipeline_id: z.uuid(), stage_id: z.uuid() },
  required: ["name", "account_id"],
  search: { A: ["name"] },
  references: { account_id: "account" },
  listFilters: ["account_id", "pipeline_id", "stage_id"],
  async prepareCreate(input, db) {
    // Default pipeline, then its first open stage; currency from the pipeline when an amount comes without one.
    if (!input.pipeline_id) {
      const { rows } = input.stage_id
        ? await db.query<{ id: string }>("select pipeline_id as id from pipeline_stages where id = $1", [input.stage_id])
        : await db.query<{ id: string }>("select id from pipelines where is_default and active");
      if (!rows[0]) throw new TerrError("validation_failed", "pipeline_id is required (no default pipeline)");
      input.pipeline_id = rows[0].id;
    }
    const pipeline = await db.query<{ currency: string | null; active: boolean }>("select currency, active from pipelines where id = $1", [
      input.pipeline_id,
    ]);
    if (!pipeline.rows[0]?.active) throw new TerrError("validation_failed", "pipeline not found or inactive");
    if (!input.stage_id) {
      const { rows } = await db.query<{ id: string }>(
        "select id from pipeline_stages where pipeline_id = $1 and kind = 'open' order by position, id limit 1",
        [input.pipeline_id],
      );
      if (!rows[0]) throw new TerrError("validation_failed", "the pipeline has no open stage");
      input.stage_id = rows[0].id;
    }
    if (input.amount != null && input.currency == null) {
      // The pipeline's currency, else the tenant's default (D20).
      const fallback = pipeline.rows[0].currency ?? (await db.query<{ c: string | null }>("select default_currency as c from tenants where id = app.tenant_id()")).rows[0]?.c;
      if (!fallback) throw new TerrError("validation_failed", "amount needs currency");
      input.currency = fallback;
    }
    const stage = await stageOf(db, input.stage_id as string);
    if (stage.pipeline_id !== input.pipeline_id) throw new TerrError("validation_failed", "stage does not belong to the pipeline");
    const missing = missingRequired(stage, input);
    if (missing.length > 0) throw new TerrError("validation_failed", "the stage requires fields", missing);
    return input;
  },
};

/** Version bump for changes to a deal's links: a stale edit elsewhere then conflicts. Proves the deal is editable. */
async function touchDeal(db: Queryable, actor: ActorContext, dealId: string): Promise<void> {
  const { rows } = await db.query("update deals set version = version + 1, updated_at = now(), updated_by = $2 where id = $1 and deleted_at is null returning id", [
    dealId,
    actor.userId,
  ]);
  if (rows.length === 0) {
    const seen = await db.query("select 1 from deals where id = $1 and deleted_at is null", [dealId]);
    throw seen.rows.length > 0 ? new TerrError("forbidden", "not allowed to change this deal") : new TerrError("not_found", "deal not found");
  }
}

export function dealCommands(): CommandDefinition[] {
  // Aggregate in the caller's RLS transaction, independently of the board's paginated deal cards.
  const totals = defineCommand({
    name: "deal.stage_totals",
    objectType: "deal",
    kind: "read",
    rbacAction: "read",
    humanOnly: true,
    defaultPolicy: "auto",
    input: z.object({ pipeline_id: z.uuid() }).strict(),
    handler: async ({ db, actor }, { pipeline_id }) => {
      const fields = await sensitivities(db, "deal");
      const visible = (name: string) => fieldAccess(actor, "deal", name, fields[name]) !== "hidden";
      if (!can(actor, "pipeline", "read") || !visible("stage_id") || !visible("pipeline_id")) {
        throw new TerrError("forbidden", "pipeline grouping is unavailable");
      }
      // Even the number of currency groups could reveal a hidden field. In that case return counts only.
      const amounts = visible("amount") && visible("currency");
      const values = amounts ? ", currency, count(amount)::int as measured, sum(amount)::text as total" : "";
      const { rows } = await db.query(
        `select stage_id, count(*)::int as records${values}
           from deals
          where pipeline_id = $1 and deleted_at is null
          group by stage_id${amounts ? ", currency" : ""}
          order by stage_id${amounts ? ", currency" : ""}`,
        [pipeline_id],
      );
      return { amounts, items: rows };
    },
  });

  const changeStage = defineCommand({
    name: "deal.change_stage",
    objectType: "deal",
    kind: "update",
    rbacAction: "update",
    input: z
      .object({
        id: z.uuid(),
        version: z.int().positive(),
        stage_id: z.uuid(),
        probability: z.int().min(0).max(100).optional(),
        lost_reason: text(200).optional(),
      })
      .strict(),
    defaultPolicy: "propose",
    event: "deal.stage_changed",
    touchedFields: (i) => ["stage_id", "probability", ...(i.lost_reason ? ["lost_reason"] : [])],
    handler: async ({ actor, db }, i) => {
      try {
        const current = await db.query<Row & { stage_id: string; pipeline_id: string }>("select * from deals where id = $1 and deleted_at is null", [i.id]);
        const deal = current.rows[0];
        if (!deal) throw new TerrError("not_found", "deal not found");
        const stage = await stageOf(db, i.stage_id);
        if (stage.pipeline_id !== deal.pipeline_id) throw new TerrError("validation_failed", "stage belongs to another pipeline");
        const after = { ...deal, ...(i.lost_reason ? { lost_reason: i.lost_reason } : {}) };
        if (stage.kind === "lost" && !after.lost_reason) throw new TerrError("validation_failed", "a lost deal needs lost_reason", ["lost_reason"]);
        const missing = missingRequired(stage, after);
        if (missing.length > 0) throw new TerrError("validation_failed", "the stage requires fields", missing);
        if (deal.version !== i.version) {
          throw new TerrError("conflict", "deal was changed by someone else", { currentVersion: deal.version, yourVersion: i.version });
        }
        const { rows } = await db.query<Row>(
          `update deals set stage_id = $3, probability = $4, lost_reason = coalesce($5, lost_reason),
                  version = version + 1, updated_at = now(), updated_by = $6
            where id = $1 and version = $2 and deleted_at is null returning *`,
          [i.id, i.version, i.stage_id, i.probability ?? stage.probability, i.lost_reason ?? null, actor.userId],
        );
        if (!rows[0]) {
          const editable = await db.query<{ ok: boolean }>("select app.can_edit('deal', id, owner_id, team_id) as ok from deals where id = $1", [i.id]);
          throw editable.rows[0]?.ok ? new TerrError("conflict", "deal was changed by someone else") : new TerrError("forbidden", "not allowed to change this deal");
        }
        await checkRecordType(db, "deal", rows[0], new Set(["stage_id", "probability", "lost_reason"]));
        return { ...(await visibleFields(db, actor, "deal", rows))[0], from_stage_id: deal.stage_id };
      } catch (err) {
        mapDbError(err, "deal");
      }
    },
  });

  const history = defineCommand({
    name: "deal.stage_history",
    objectType: "deal",
    kind: "read",
    rbacAction: "read",
    input: z.object({ id: z.uuid() }).strict(),
    defaultPolicy: "auto",
    handler: async ({ db }, i) => {
      const { rows } = await db.query(
        `select from_stage_id, to_stage_id, changed_at, changed_by, amount, probability
           from deal_stage_history where deal_id = $1 order by changed_at, id`,
        [i.id],
      );
      return { items: rows };
    },
  });

  const addContact = defineCommand({
    name: "deal.add_contact",
    objectType: "deal",
    kind: "update",
    rbacAction: "update",
    input: z.object({ deal_id: z.uuid(), contact_id: z.uuid(), role: z.enum(DEAL_CONTACT_ROLES).default("other") }).strict(),
    defaultPolicy: "propose",
    handler: async ({ actor, db }, i) => {
      try {
        const contact = await db.query("select 1 from contacts where id = $1 and deleted_at is null", [i.contact_id]);
        if (contact.rows.length === 0) throw new TerrError("validation_failed", "contact not found");
        await touchDeal(db, actor, i.deal_id);
        await db.query(
          `insert into deal_contacts (tenant_id, deal_id, contact_id, role) values ($1, $2, $3, $4)
           on conflict (tenant_id, deal_id, contact_id) do update set role = excluded.role`,
          [actor.tenantId, i.deal_id, i.contact_id, i.role],
        );
        return { deal_id: i.deal_id, contact_id: i.contact_id, role: i.role };
      } catch (err) {
        mapDbError(err, "deal");
      }
    },
  });

  const removeContact = defineCommand({
    name: "deal.remove_contact",
    objectType: "deal",
    kind: "update",
    rbacAction: "update",
    input: z.object({ deal_id: z.uuid(), contact_id: z.uuid() }).strict(),
    defaultPolicy: "propose",
    handler: async ({ actor, db }, i) => {
      try {
        await touchDeal(db, actor, i.deal_id);
        const { rows } = await db.query("delete from deal_contacts where deal_id = $1 and contact_id = $2 returning contact_id", [i.deal_id, i.contact_id]);
        if (rows.length === 0) throw new TerrError("not_found", "contact is not on this deal");
        return { deal_id: i.deal_id, contact_id: i.contact_id };
      } catch (err) {
        mapDbError(err, "deal");
      }
    },
  });

  const contacts = defineCommand({
    name: "deal.contacts",
    objectType: "deal",
    kind: "read",
    rbacAction: "read",
    input: z.object({ deal_id: z.uuid() }).strict(),
    defaultPolicy: "auto",
    handler: async ({ db }, i) => {
      // Only contacts the caller can see (RLS on contacts) are listed; their fields come from contact.get.
      const { rows } = await db.query(
        `select dc.contact_id, dc.role from deal_contacts dc
           join contacts c on c.tenant_id = dc.tenant_id and c.id = dc.contact_id and c.deleted_at is null
          where dc.deal_id = $1 order by dc.created_at`,
        [i.deal_id],
      );
      return { items: rows };
    },
  });

  return [changeStage, history, totals, addContact, removeContact, contacts];
}
