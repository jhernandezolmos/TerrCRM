/** People-only configuration of D5 roles, additive grants and teams. No permission-changing tool is exposed. */
import { AGENT_ROLE_NAMES, defineCommand, isTenantAdmin, TerrError, uuidv7, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { label } from "./labels.js";
import { assertTenantLanguage, withDisplayLabel } from "./languages.js";
import { objectName, requireObject } from "./objects.js";
import { mapDbError } from "./records.js";

const action = z.enum(["read", "create", "update", "delete", "share", "approve", "export"]);
const scope = z.enum(["own", "team", "all"]).nullable();
const level = z.enum(["hidden", "read", "edit"]).nullable();
const protectedRoles = ["owner", "admin", ...AGENT_ROLE_NAMES];
const admin = {objectType: "tenant", rbacAction: "admin", humanOnly: true, defaultPolicy: "auto"} as const;
function ensureAdmin(actor: ActorContext) {
  if (!isTenantAdmin(actor) || !actor.userId) throw new TerrError("forbidden", "workspace administrator required");
}

async function lockSet(db: Queryable, id: string) {
  const {rows} = await db.query<{kind:string;api_name:string}>("select api_name,kind from permission_sets where id=$1 for update",[id]);
  const profile=rows[0];
  if (!profile || protectedRoles.includes(profile.api_name)) throw new TerrError("forbidden", "this permission profile cannot be changed");
  return profile;
}

export const fixedFields = new Set(["id","tenant_id","version","object_type","search","custom","deleted_at","created_by","updated_by","created_at","updated_at"]);
/** Resolve real fields, including workspace-defined values. Never accept arbitrary column or table names. */
export async function configurableFields(db: Queryable, object: string) {
  const {table} = await requireObject(db,object);
  const fields = await db.query<{field:string}>(`select column_name as field from information_schema.columns
    where table_schema='public' and table_name=$1
    union select f.api_name from field_definitions f join object_definitions o on (o.tenant_id,o.id)=(f.tenant_id,f.object_id)
    where o.api_name=$2 and f.is_custom`,[table,object]);
  return new Set(fields.rows.map(f=>f.field).filter(name=>!fixedFields.has(name)));
}

export function accessCommands(): CommandDefinition[] {
  const list = defineCommand({
    ...admin, name:"access.list", kind:"read", input:z.object({}).strict(),
    handler: async ({db, actor})=>{
      ensureAdmin(actor);
      const profiles = await db.query<{id:string;api_name:string;label:unknown}>(`select id,api_name,kind,label,description,is_system
        from permission_sets where not (api_name=any($1::text[])) order by kind,api_name`,[AGENT_ROLE_NAMES]);
      const ids = [profiles.rows.map(p=>p.id)];
      const teams = await db.query<{id:string;label:unknown}>("select id,api_name,label from teams order by api_name");
      return {
        profiles:withDisplayLabel(profiles.rows,actor).map(p=>({...p,locked:protectedRoles.includes(p.api_name)})),
        teams:withDisplayLabel(teams.rows,actor),
        items:(await db.query("select permission_set_id,object,action,scope from permission_set_items where permission_set_id=any($1::uuid[]) order by object,action",ids)).rows,
        rules:(await db.query("select permission_set_id,object,field,access from field_rules where permission_set_id=any($1::uuid[]) order by object,field",ids)).rows,
        assignments:(await db.query("select user_id,permission_set_id from user_permission_sets where permission_set_id=any($1::uuid[])",ids)).rows
      };
    }
  });
  const create = defineCommand({
    ...admin, name:"access.create", kind:"create",
    input:z.object({kind:z.enum(["team","role","set"]),api_name:objectName,label}).strict(),
    handler:async({db,actor},i)=>{
      ensureAdmin(actor);
      await assertTenantLanguage(db,{label:i.label});
      if(i.api_name.startsWith("agent_") || protectedRoles.includes(i.api_name)) throw new TerrError("validation_failed","reserved name");
      const id=uuidv7();
      const values=[actor.tenantId,id,i.api_name,JSON.stringify(i.label)];
      try {
        if(i.kind==="team") await db.query("insert into teams (tenant_id,id,api_name,label) values ($1,$2,$3,$4)",values);
        else {
          await db.query("insert into permission_sets (tenant_id,id,api_name,label,kind) values ($1,$2,$3,$4,$5)",[...values,i.kind]);
          if (i.kind==="role") await db.query(`insert into permission_set_items (tenant_id,permission_set_id,object,action,scope)
            values ($1,$2,'schema','read','all'),($1,$2,'pipeline','read','all'),($1,$2,'profile','update','own')`,[actor.tenantId,id]);
        }
      } catch(err){mapDbError(err,"access profile");}
      return {id,kind:i.kind,api_name:i.api_name};
    }
  });
  const configure = defineCommand({
    ...admin, name:"access.configure", kind:"update",
    input:z.object({id:z.uuid(),object:objectName,
      permissions:z.array(z.object({action,previous:scope,scope}).strict()).max(7).default([]),
      fields:z.array(z.object({field:objectName,previous:level,access:level}).strict()).max(500).default([])
    }).strict().refine(i=>i.permissions.length+i.fields.length>0,"choose a change"),
    handler:async({db,actor},i)=>{
      ensureAdmin(actor);
      await lockSet(db,i.id);
      // Pages is a private resource with no configurable CRM fields or team defaults.
      const allowed=i.object==="page" ? new Set<string>() : await configurableFields(db,i.object);
      if (i.object==="page" && i.permissions.some(p=>p.scope!==null&&(p.action==="export"||p.scope==="team"))) {
        throw new TerrError("validation_failed","Use own or all for Pages. Share published items explicitly.");
      }
      const stale=()=>new TerrError("conflict","these permissions changed since you opened them");
      for (const p of i.permissions) {
        const keys=[i.id,i.object,p.action];
        const current=await db.query<{scope:string}>("select scope from permission_set_items where permission_set_id=$1 and object=$2 and action=$3",keys);
        if((current.rows[0]?.scope??null)!==p.previous) throw stale();
        if(p.scope===null) await db.query("delete from permission_set_items where permission_set_id=$1 and object=$2 and action=$3",keys);
        else await db.query(`insert into permission_set_items (tenant_id,permission_set_id,object,action,scope)
          values(app.tenant_id(),$1,$2,$3,$4) on conflict (tenant_id,permission_set_id,object,action) do update set scope=excluded.scope`,[...keys,p.scope]);
      }
      for(const rule of i.fields){
        if(!allowed.has(rule.field)) throw new TerrError("validation_failed","field is unavailable");
        const keys=[i.id,i.object,rule.field];
        const current=await db.query<{access:string}>("select access from field_rules where permission_set_id=$1 and object=$2 and field=$3",keys);
        if((current.rows[0]?.access??null)!==rule.previous) throw stale();
        if(rule.access===null) await db.query("delete from field_rules where permission_set_id=$1 and object=$2 and field=$3",keys);
        else await db.query(`insert into field_rules (tenant_id,permission_set_id,object,field,access)
          values(app.tenant_id(),$1,$2,$3,$4) on conflict (tenant_id,permission_set_id,object,field) do update set access=excluded.access`,[...keys,rule.access]);
      }
      return {id:i.id,object:i.object,permissions:i.permissions.length,fields:i.fields.length};
    }
  });
  const assign=defineCommand({
    ...admin,name:"access.assign",kind:"update",
    input:z.object({id:z.uuid(),user_id:z.uuid(),granted:z.boolean()}).strict(),
    handler:async({actor,db},i)=>{
      ensureAdmin(actor);
      if((await lockSet(db,i.id)).kind!=="set")throw new TerrError("validation_failed","only permission sets can be assigned here");
      const member=await db.query<{role:string}>("select role from memberships where user_id=$1 for update",[i.user_id]);
      if(!member.rows[0])throw new TerrError("not_found","member not found");
      if(member.rows[0].role==="owner" && actor.role!=="owner")throw new TerrError("forbidden","only owners may change another owner's grants");
      if(i.granted)await db.query(`insert into user_permission_sets (tenant_id,user_id,permission_set_id,granted_by)
        values(app.tenant_id(),$1,$2,$3) on conflict do nothing`,[i.user_id,i.id,actor.userId]);
      else await db.query("delete from user_permission_sets where user_id=$1 and permission_set_id=$2",[i.user_id,i.id]);
      return i;
    }
  });
  return [list,create,configure,assign];
}
