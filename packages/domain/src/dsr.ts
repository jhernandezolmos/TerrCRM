/**
 * GDPR data subject requests (docs/domain-model.md §5, D26) and audit verification.
 *
 * - `dsr.export`: everything Terr holds about one contact, as JSON (fields the caller may not see stay hidden, so an
 *   export for a data subject is run by an admin). Audited with counts only, never the data; no event.
 * - `dsr.erase`: deletes the contact and what is only theirs, unlinks what is shared, redacts audit entries, events,
 *   webhook deliveries and proposals that mention them (`app.dsr_erase_contact`, 0017). Tenant admins, human-only,
 *   irreversible: the caller must send `confirm: true`.
 * - `audit.verify`: re-hashes the tenant's audit chain (redacted entries included). Tenant admins.
 */
import { auditEntryFromRow, defineCommand, TerrError, verifyChain, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { contactTranscripts } from "./calls.js";
import { mapDbError, visibleFields, type Row } from "./records.js";

const FORMAT = "terr.dsr.v1";

export function dsrCommands(): CommandDefinition[] {
  const exportContact = defineCommand({
    name: "dsr.export",
    objectType: "contact",
    kind: "read",
    rbacAction: "export",
    humanOnly: true,
    auditRead: true,
    defaultPolicy: "auto",
    input: z.object({ contact_id: z.uuid() }).strict(),
    auditResult: (r: { sections: Record<string, unknown[]> }) => ({ format: FORMAT, counts: Object.fromEntries(Object.entries(r.sections).map(([k, v]) => [k, v.length])) }),
    handler: async ({ actor, db }, i) => {
      const contact = await db.query<Row>("select * from contacts where id = $1", [i.contact_id]);
      if (!contact.rows[0]) throw new TerrError("not_found", "contact not found");
      const cid = i.contact_id;
      const linked = async (object: "activity" | "task", table: string, links: string, key: string) =>
        visibleFields(
          db,
          actor,
          object,
          (await db.query<Row>(`select x.* from ${table} x join ${links} l on l.tenant_id = x.tenant_id and l.${key} = x.id where l.object_type = 'contact' and l.record_id = $1 order by x.id`, [cid])).rows,
        );
      const sections: Record<string, unknown[]> = {
        contact: await visibleFields(db, actor, "contact", contact.rows),
        accounts: (
          await db.query(
            `select ac.account_id, a.name as account_name, ac.role, ac.is_primary, ac.started_at, ac.ended_at
               from account_contacts ac join accounts a on a.tenant_id = ac.tenant_id and a.id = ac.account_id where ac.contact_id = $1 order by ac.account_id`,
            [cid],
          )
        ).rows,
        deals: (
          await db.query(
            `select dc.deal_id, d.name as deal_name, dc.role from deal_contacts dc join deals d on d.tenant_id = dc.tenant_id and d.id = dc.deal_id
              where dc.contact_id = $1 order by dc.deal_id`,
            [cid],
          )
        ).rows,
        // The metadata identifies each original file. The human can retrieve those separately
        // via attachment.download, which checks the parent's current export scope.
        attachments: (await db.query(`select id,file_name,media_type,octet_length(content) as bytes,created_at
          from record_attachments where object_type='contact' and record_id=$1 order by created_at,id`,[cid])).rows,
        page_data: (await db.query("select page_id,key,value,version,updated_at from page_data where scope='record' and object_type='contact' and record_id=$1 order by page_id,key", [cid])).rows,
        call_transcripts: await contactTranscripts({ actor, db }, cid),
        activities: await linked("activity", "activities", "activity_links", "activity_id"),
        tasks: await linked("task", "tasks", "task_links", "task_id"),
        record_links: (
          await db.query(
            "select from_object, from_id, to_object, to_id, relation, created_at from record_links where (from_object = 'contact' and from_id = $1) or (to_object = 'contact' and to_id = $1)",
            [cid],
          )
        ).rows,
        shares: (await db.query("select grantee_type, grantee_id, access, granted_by, granted_at, expires_at, reason from record_shares where object_type = 'contact' and record_id = $1", [cid])).rows,
        // Processing history: who did what and when (never the logged data itself).
        processing: (
          await db.query(
            `select at, command, actor_type, user_id, agent_id, client_id from audit_log
              where tenant_id = app.tenant_id() and data::text like '%' || $1 || '%' order by seq`,
            [cid],
          )
        ).rows,
      };
      return { format: FORMAT, generated_at: new Date().toISOString(), subject: { object: "contact", id: cid }, sections };
    },
  });

  const erase = defineCommand({
    name: "dsr.erase",
    objectType: "contact",
    kind: "delete",
    rbacAction: "admin",
    humanOnly: true,
    event: "contact.erased",
    defaultPolicy: "auto",
    input: z.object({ contact_id: z.uuid(), confirm: z.literal(true) }).strict(),
    handler: async ({ db }, i) => {
      // The caller must be able to see the contact (RLS) before the owner-role function touches anything.
      const seen = await db.query("select 1 from contacts where id = $1", [i.contact_id]);
      if (!seen.rows[0]) throw new TerrError("not_found", "contact not found");
      try {
        const { rows } = await db.query<{ n: Record<string, number> }>("select app.dsr_erase_contact($1) as n", [i.contact_id]);
        return { contact_id: i.contact_id, erased: true, ...rows[0]!.n };
      } catch (err) {
        if ((err as { code?: string }).code === "P0002") throw new TerrError("not_found", "contact not found");
        mapDbError(err, "contact");
      }
    },
  });

  const verify = defineCommand({
    name: "audit.verify",
    objectType: "audit",
    kind: "read",
    rbacAction: "admin",
    defaultPolicy: "auto",
    input: z.object({}).strict(),
    handler: async ({ db }) => {
      const { rows } = await db.query<Record<string, unknown>>("select * from audit_log where tenant_id = app.tenant_id() order by seq");
      return verifyChain(rows.map(auditEntryFromRow));
    },
  });

  // A metadata-only timeline. The audit payload may contain both old and new customer data.
  const list = defineCommand({
    name:"audit.list", objectType:"audit", kind:"read", rbacAction:"admin", humanOnly:true, defaultPolicy:"auto",
    input:z.object({
      before:z.string().regex(/^[0-9]{1,18}$/).optional(), limit:z.int().min(1).max(100).default(40),
      command:z.string().trim().max(120).optional(), actor_type:z.enum(["user","agent","oauth_client","api_token","system"]).optional(),
      user_id:z.uuid().optional(), since:z.iso.datetime({offset:true}).optional(), until:z.iso.datetime({offset:true}).optional()
    }).strict(),
    handler:async({db},i)=>{
      const {rows}=await db.query<{seq:string}>(`select seq, at, user_id, actor_type,
        client_id is not null as via_client, agent_id is not null as via_agent, proposal_id, command, object_type, redacted_at
        from audit_log where tenant_id=app.tenant_id()
        and ($1::bigint is null or seq<$1) and ($2::text is null or strpos(lower(command),lower($2))>0)
        and ($3::text is null or actor_type=$3) and ($4::uuid is null or user_id=$4)
        and ($5::timestamptz is null or at>=$5) and ($6::timestamptz is null or at<$6)
        order by seq desc limit $7`,[i.before,i.command,i.actor_type,i.user_id,i.since,i.until,i.limit+1]);
      return {items:rows.slice(0,i.limit),next:rows.length>i.limit?String(rows[i.limit-1]!.seq):null};
    }
  });
  return [exportContact, erase, verify, list];
}
