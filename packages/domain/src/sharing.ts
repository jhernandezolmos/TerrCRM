/**
 * Manual record sharing (D5, docs/security-model.md §2.4): `<object>.share` / `<object>.unshare`.
 * Web UI only: `rbacAction: "share"` is human-only in the command layer (never MCP, never Omy, never an
 * agent-limited actor). The checks here give clear errors; RLS (migration 0006, app.can_grant) enforces the
 * same rules if the command layer is bypassed. Grant and revoke are audited and emitted (record.shared/unshared).
 */
import { defineCommand, TerrError, uuidv7, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { objectName, objectTable, recordExists } from "./objects.js";

const grantee = { granteeType: z.enum(["user", "team"]), granteeId: z.uuid() };

export const shareInput = z.object({
  recordId: z.uuid(),
  ...grantee,
  access: z.enum(["read", "edit"]),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});
export const unshareInput = z.object({ recordId: z.uuid(), ...grantee });

export interface ShareResult {
  shareId: string;
  objectType: string;
  recordId: string;
  granteeType: "user" | "team";
  granteeId: string;
  access: "read" | "edit";
  expiresAt: string | null;
}

/** The record must be shareable (app.record_table: accounts, contacts, deals, custom objects) and visible. */
async function assertVisible(db: Queryable, objectType: string, recordId: string): Promise<void> {
  const { rows } = await db.query<{ t: string | null }>("select app.record_table($1) as t", [objectType]);
  if (objectType !== "page" && !rows[0]?.t) throw new TerrError("validation_failed", `${objectType} records cannot be shared`);
  if (objectType === "page") {
    const page = await db.query("select id from pages where id=$1 and deleted_at is null and app.page_manager(owner_id)", [recordId]);
    if (!page.rows.length) throw new TerrError("not_found", "page not found");
    return;
  }
  if (!(await recordExists(db, objectType, recordId))) throw new TerrError("not_found", `${objectType} not found`);
}

async function assertGrantee(db: Queryable, type: "user" | "team", id: string): Promise<void> {
  const sql = type === "user" ? "select 1 from memberships where user_id = $1" : "select 1 from teams where id = $1";
  const { rows } = await db.query(sql, [id]);
  if (rows.length === 0) throw new TerrError("validation_failed", `${type} is not part of this tenant`);
}

/**
 * `<objectType>.share` / `.unshare` for one object; with `dynamic`, `record.share` / `record.unshare` for every custom
 * object, which take the object's api_name as `object` (D19).
 */
export function sharingCommands(name: string, dynamic = false): CommandDefinition[] {
  const objectInput = dynamic ? { object: objectName } : {};
  const objectOf = (i: unknown): string => (dynamic ? (i as { object: string }).object : name);
  const objectTypeOf = dynamic ? objectOf : undefined;
  const share = defineCommand({
    name: `${name}.share`,
    objectType: name,
    objectTypeOf,
    kind: "update",
    rbacAction: "share",
    input: shareInput.extend(objectInput),
    defaultPolicy: "auto",
    event: "record.shared",
    handler: async ({ actor, db }, i): Promise<ShareResult> => {
      const objectType = objectOf(i);
      if (dynamic && !(await objectTable(db, objectType))?.custom) throw new TerrError("validation_failed", `unknown custom object ${objectType}`);
      await assertVisible(db, objectType, i.recordId);
      if (objectType === "page" && i.access !== "read") throw new TerrError("forbidden", "Pages can be shared for viewing only");
      await assertGrantee(db, i.granteeType, i.granteeId);
      if (i.expiresAt && Date.parse(i.expiresAt) <= Date.now()) throw new TerrError("validation_failed", "expiresAt must be in the future");
      const { rows } = await db.query<{ ok: boolean }>("select case when $1='page' then $3='read' and app.page_can_grant($2) else app.can_grant($1, $2, $3) end as ok", [objectType, i.recordId, i.access]);
      if (!rows[0]?.ok) {
        throw new TerrError("forbidden", i.access === "edit" ? `granting edit needs edit access to this ${objectType}` : `may not share this ${objectType}`);
      }
      // One share per grantee and record: a new grant replaces the old one (e.g. read -> edit).
      await db.query("delete from record_shares where object_type = $1 and record_id = $2 and grantee_type = $3 and grantee_id = $4", [
        objectType,
        i.recordId,
        i.granteeType,
        i.granteeId,
      ]);
      const shareId = uuidv7();
      await db.query(
        `insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by, expires_at, reason)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [actor.tenantId, shareId, objectType, i.recordId, i.granteeType, i.granteeId, i.access, actor.userId, i.expiresAt ?? null, i.reason ?? null],
      );
      return { shareId, objectType, recordId: i.recordId, granteeType: i.granteeType, granteeId: i.granteeId, access: i.access, expiresAt: i.expiresAt ?? null };
    },
  });

  const unshare = defineCommand({
    name: `${name}.unshare`,
    objectType: name,
    objectTypeOf,
    kind: "update",
    rbacAction: "share",
    input: unshareInput.extend(objectInput),
    defaultPolicy: "auto",
    event: "record.unshared",
    handler: async ({ db }, i) => {
      const objectType = objectOf(i);
      const where = "object_type = $1 and record_id = $2 and grantee_type = $3 and grantee_id = $4";
      const args = [objectType, i.recordId, i.granteeType, i.granteeId];
      const { rows } = await db.query<{ id: string }>(`delete from record_shares where ${where} returning id`, args);
      if (rows.length > 0) return { shareId: rows[0]!.id, objectType, recordId: i.recordId, granteeType: i.granteeType, granteeId: i.granteeId };
      const seen = await db.query(`select 1 from record_shares where ${where}`, args);
      throw seen.rows.length > 0 ? new TerrError("forbidden", `may not revoke this share`) : new TerrError("not_found", "share not found");
    },
  });
  const options = defineCommand({
    name: `${name}.sharing`, objectType: name, objectTypeOf, kind: "read",
    rbacAction: "share", humanOnly: true, defaultPolicy: "auto",
    input: z.object({recordId:z.uuid(), ...objectInput}).strict(),
    handler: async ({ db }, i) => {
      const obj = objectOf(i);
      if (dynamic && !(await objectTable(db, obj))?.custom) throw new TerrError("validation_failed", "unknown custom object");
      await assertVisible(db,obj,i.recordId);
      const args = [obj,i.recordId];
      const grants = await db.query<{read:boolean;edit:boolean}>(
        "select case when $1='page' then app.page_can_grant($2) else app.can_grant($1,$2,'read') end as read, app.can_grant($1,$2,'edit') as edit",args);
      if (!grants.rows[0]?.read) throw new TerrError("forbidden","cannot share this record");
      const targets = await db.query(
        `select 'user' as kind, m.user_id as id, u.display_name as name from memberships m join users u on u.id=m.user_id
         union all select 'team', id, api_name from teams order by name`);
      const shares = await db.query(
        "select grantee_type, grantee_id, access, expires_at from record_shares where object_type=$1 and record_id=$2 and rule_id is null",args);
      return {targets:targets.rows, shares:shares.rows, edit:obj !== "page" && grants.rows[0].edit};
    },
  });
  return [share, unshare, options];
}

/** Objects whose records can be shared today (grows with milestone B). Keep in step with app.record_table. */
export const SHAREABLE_OBJECTS = ["account", "contact", "deal", "page"] as const;
