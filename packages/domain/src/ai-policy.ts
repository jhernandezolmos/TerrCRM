/**
 * AI egress policy (C2, D31): what tenant admins let reach the external channel (MCP clients, API tokens, Omy).
 * People in the UI are not affected; every setting only removes access, on top of the user's own rights.
 * - Objects: `propose` (default), `read` (no proposals), `none` (invisible).
 * - Fields: blocked one by one (standard or custom); `restricted` never reaches AI; `personal` only when opted in.
 * - Records: people keep single records away from AI (`ai_exclusion.set`); admins exclude whole record types.
 * All commands are for people only: never over MCP or by Omy (AGENTS.md rule 5). Enforcement: `can` and
 * `fieldAccess` in @terr/core (command layer, MCP catalogue) and restrictive RLS policies (0020).
 */
import { can, defineCommand, TerrError, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { objectName, requireObject } from "./objects.js";

const fieldName = z.string().regex(/^[a-z][a-z0-9_]*$/).max(63);
const FIXED_FIELDS = new Set(["id", "tenant_id"]);

export function aiPolicyCommands(): CommandDefinition[] {
  const admin = { objectType: "ai_policy", rbacAction: "admin" as const, defaultPolicy: "auto" as const, humanOnly: true };

  const get = defineCommand({
    ...admin,
    name: "ai_policy.get",
    kind: "read",
    input: z.object({}).strict(),
    handler: async ({ db }) => {
      const objects = await db.query("select object_type, access from ai_object_policies order by object_type");
      const fields = await db.query("select object_type, field from ai_field_blocks order by object_type, field");
      const settings = await db.query<{ personal_data: boolean }>("select personal_data from tenant_ai_settings");
      const types = await db.query("select id, object_type, api_name from record_types where ai_excluded order by object_type, api_name");
      const excluded = await db.query<{ n: number }>("select count(*)::int as n from ai_exclusions");
      return {
        default_object_access: "propose",
        objects: objects.rows,
        blocked_fields: fields.rows,
        personal_data: settings.rows[0]?.personal_data ?? false,
        excluded_record_types: types.rows,
        excluded_records: excluded.rows[0]?.n ?? 0,
      };
    },
  });

  const setObject = defineCommand({
    ...admin,
    name: "ai_policy.set_object",
    kind: "update",
    input: z.object({ object: objectName, access: z.enum(["none", "read", "propose"]) }).strict(),
    handler: async ({ actor, db }, i) => {
      await requireObject(db, i.object);
      if (i.access === "propose") await db.query("delete from ai_object_policies where object_type = $1", [i.object]);
      else
        await db.query(
          `insert into ai_object_policies (tenant_id, object_type, access, updated_by) values ($1, $2, $3, $4)
           on conflict (tenant_id, object_type) do update set access = excluded.access, updated_at = now(), updated_by = excluded.updated_by`,
          [actor.tenantId, i.object, i.access, actor.userId],
        );
      return { object: i.object, access: i.access };
    },
  });

  const setField = defineCommand({
    ...admin,
    name: "ai_policy.set_field",
    kind: "update",
    input: z.object({ object: objectName, field: fieldName, access: z.enum(["none", "read"]) }).strict(),
    handler: async ({ actor, db }, i) => {
      await requireObject(db, i.object);
      if (FIXED_FIELDS.has(i.field)) throw new TerrError("validation_failed", `${i.field} cannot be blocked`);
      if (i.access === "read") await db.query("delete from ai_field_blocks where object_type = $1 and field = $2", [i.object, i.field]);
      else
        await db.query(
          "insert into ai_field_blocks (tenant_id, object_type, field, created_by) values ($1, $2, $3, $4) on conflict do nothing",
          [actor.tenantId, i.object, i.field, actor.userId],
        );
      return { object: i.object, field: i.field, access: i.access };
    },
  });

  const setPersonal = defineCommand({
    ...admin,
    name: "ai_policy.set_personal_data",
    kind: "update",
    input: z.object({ allowed: z.boolean() }).strict(),
    handler: async ({ actor, db }, i) => {
      await db.query(
        `insert into tenant_ai_settings (tenant_id, personal_data, updated_by) values ($1, $2, $3)
         on conflict (tenant_id) do update set personal_data = excluded.personal_data, updated_at = now(), updated_by = excluded.updated_by`,
        [actor.tenantId, i.allowed, actor.userId],
      );
      return { personal_data: i.allowed };
    },
  });

  const setRecordType = defineCommand({
    ...admin,
    name: "ai_policy.set_record_type",
    kind: "update",
    input: z.object({ id: z.uuid(), excluded: z.boolean() }).strict(),
    handler: async ({ db }, i) => {
      const { rows } = await db.query("update record_types set ai_excluded = $2 where id = $1 returning id, object_type, api_name, ai_excluded", [i.id, i.excluded]);
      if (!rows[0]) throw new TerrError("not_found", "record type not found");
      return rows[0];
    },
  });

  // Anyone who may update a record may keep it away from AI (or bring it back).
  const exclude = defineCommand({
    name: "ai_exclusion.set",
    objectType: "ai_policy",
    kind: "update",
    rbacAction: "update",
    humanOnly: true,
    authorizedInHandler: true,
    defaultPolicy: "auto",
    input: z.object({ object: objectName, id: z.uuid(), excluded: z.boolean() }).strict(),
    handler: async (ctx, i) => {
      const { actor, db } = ctx;
      await requireObject(db, i.object);
      const scope = can(actor, i.object, "update");
      if (!scope) throw new TerrError("forbidden", `may not update ${i.object}`);
      const rec = await ctx.readFields!(i.object, i.id, ["owner_id", "team_id"]); // not visible -> not_found
      const mine = rec.owner_id === actor.userId;
      const team = typeof rec.team_id === "string" && actor.teamIds.includes(rec.team_id);
      if (!(scope === "all" || mine || (scope === "team" && team))) throw new TerrError("forbidden", `may not update this ${i.object}`);
      if (i.excluded)
        await db.query("insert into ai_exclusions (tenant_id, object_type, record_id, created_by) values ($1, $2, $3, $4) on conflict do nothing", [
          actor.tenantId,
          i.object,
          i.id,
          actor.userId,
        ]);
      else await db.query("delete from ai_exclusions where object_type = $1 and record_id = $2", [i.object, i.id]);
      return { object: i.object, id: i.id, excluded: i.excluded };
    },
  });

  const status=defineCommand({
    name:"ai_exclusion.get", objectType:"ai_policy",kind:"read",rbacAction:"read",humanOnly:true,authorizedInHandler:true,defaultPolicy:"auto",
    input:z.object({object:objectName,id:z.uuid()}).strict(),
    handler:async(ctx,i)=>{
      const {db,actor}=ctx;
      await requireObject(db,i.object);
      if(!can(actor,i.object,"read"))throw new TerrError("forbidden","missing read access");
      const rec=await ctx.readFields!(i.object,i.id,["owner_id","team_id"]);
      const scope=can(actor,i.object,"update");
      const editable=!!scope && (scope==="all" || rec.owner_id===actor.userId || (scope==="team" && typeof rec.team_id==="string" && actor.teamIds.includes(rec.team_id)));
      const {rows}=await db.query("select 1 from ai_exclusions where object_type=$1 and record_id=$2",[i.object,i.id]);
      return {excluded:rows.length>0,editable};
    }
  });
  return [get, setObject, setField, setPersonal, setRecordType, exclude, status];
}
