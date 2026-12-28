/** Presentations (D47) on a REAL Postgres: export scope, field rules, audit redaction and private templates. */
import type { ActorContext, CommandOutcome, CommandServices } from "@terr/core";
import { createTenant, grantPlatformAdmin, loadActor, migrate, withActor, runCommand } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_presentations_${Date.now()}`;
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const OUTSIDER = id(0xa9); // has an account, member of another tenant
let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
let system: pg.Pool;
let tenant: string;
const registry = domainRegistry();
let n = 0;
// Stands in for AuthService.inviteToTenant: a token only for a new user.
const services: CommandServices = {
  async inviteUser(email, displayName) {
    const existing = (await su.query<{ id: string }>("select id from users where email = $1", [email.toLowerCase()])).rows[0];
    if (existing) return { userId: existing.id, created: false };
    const userId = id(0xc00 + ++n);
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [userId, email.toLowerCase(), displayName]);
    return { userId, created: true, token: `secret-invite-token-${n}`, expiresAt: new Date(Date.now() + 86_400_000) };
  },
};

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: tenant, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
const run = async (by: ActorContext, command: string, input: unknown): Promise<CommandOutcome> =>
  runCommand(app, registry, by, command, input, {}, { services });
async function result<T = Record<string, unknown>>(by: ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

interface Value {key:string;label:string|null;value:string|null;unit:string|null}
interface Data {name:string;fields:Value[];related:Record<string,{rows:Value[][];more:boolean}>}
const get=(by:ActorContext,object:string,id:string)=>result<Data>(by,"presentation.data",{object,id,purpose:"download"});
const value=(data:Data,key:string)=>data.fields.find(f=>f.key===key);

beforeAll(async () => {
  admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  for (const role of ["terr_owner", "terr_app", "terr_system"]) {
    await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
  }
  await admin.query(`create database ${dbName}`);
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  su = new pg.Pool({ connectionString: url.toString() });
  su.on("error", ignoreTeardownKill);
  await migrate(su);
  await su.query("insert into users (id, email, display_name) values ($1, 'owner@x.test', 'Owner'), ($2, 'outsider@x.test', 'Outsider')", [OWNER, OUTSIDER]);
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  await grantPlatformAdmin(system, null, OWNER);
  tenant = await createTenant(system, OWNER, { name: "Club", ownerUserId: OWNER });
  await createTenant(system, OWNER, { name: "Other", ownerUserId: OUTSIDER });
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("presentations",()=>{
  it("returns readable values for a record, its account and its related people, and audits ids and counts only",async()=>{
    const owner=await actor(OWNER);
    await result(owner,"field.create",{object:"deal",api_name:"segment",label:{en:"Segment"},type:"picklist",options:{values:[{value:"tier_1",label:{en:"Tier one"}}]}});
    const account=await result<{id:string}>(owner,"account.create",{name:"Slides Hall",industry:"Sport"});
    const contact=await result<{id:string}>(owner,"contact.create",{first_name:"Ana",last_name:"Slidewell",email:"ana@example.test",account_id:account.id,lawful_basis:"contract"});
    const pipeline=await result<{id:string}>(owner,"pipeline.create",{api_name:"sales",label:{en:"Sales"},is_default:true});
    await result(owner,"pipeline.add_stage",{pipeline_id:pipeline.id,api_name:"lead",label:{en:"First talk"},position:0,probability:10,kind:"open"});
    const deal=await result<{id:string}>(owner,"deal.create",{name:"Slides deal",account_id:account.id,amount:"1200.50",currency:"EUR",close_date:"2027-03-28",custom:{segment:"tier_1"}});
    const data=await get(owner,"deal",deal.id);
    expect(data.name).toBe("Slides deal");
    expect(value(data,"amount")).toMatchObject({value:"1200.50",unit:"EUR"});
    expect(value(data,"close_date")?.value).toBe("2027-03-28");
    expect(value(data,"segment")).toMatchObject({value:"Tier one",label:"Segment"});
    expect(value(data,"account.industry")?.value).toBe("Sport");
    expect(value(data,"owner")?.value).toBe("Owner");
    expect(value(data,"stage")?.value).toBe("First talk");
    expect(data.fields.some(f=>f.key.endsWith("_id"))).toBe(false);
    const parent=await get(owner,"account",account.id);
    expect(parent.related.contacts?.rows).toHaveLength(1);
    expect(parent.related.deals?.rows).toHaveLength(1);
    expect(JSON.stringify(await get(owner,"contact",contact.id))).not.toContain("lawful_basis");
    const audit=JSON.stringify((await su.query("select data from audit_log where command='presentation.data'")).rows);
    expect(audit).toContain("download");
    for(const secret of ["Slidewell","ana@example.test","1200.50"])expect(audit).not.toContain(secret);
  });
  it("needs export as well as read, narrows to the export scope and leaves out hidden fields and people it may not export",async()=>{
    const owner=await actor(OWNER);
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"slides@example.test",display_name:"Rep",role:"admin"});
    const {id}=await result<{id:string}>(owner,"account.create",{name:"Scoped Hall",phone:"555123"});
    await result(owner,"contact.create",{last_name:"Private",account_id:id,lawful_basis:"contract"});
    const other=await actor(user_id);
    const limited=(permissions:string[]):ActorContext=>({...other,permissions:new Set(permissions) as ActorContext["permissions"]});
    await fails(get(limited(["account:read:all"]),"account",id),"forbidden");
    await fails(get(limited(["account:export:all"]),"account",id),"forbidden");
    await fails(get(limited(["account:read:all","account:export:own"]),"account",id),"not_found");
    const plain=await get(limited(["account:read:all","account:export:all","contact:read:all"]),"account",id);
    expect(plain.related).toEqual({});
    expect(value(plain,"owner")?.value??null).toBeNull();
    const hidden=await get({...owner,fieldRules:new Map([["account.phone","hidden"]])},"account",id);
    expect(JSON.stringify(hidden)).not.toContain("555123");
    await fails(get({...owner,actorType:"oauth_client"},"account",id),"forbidden");
    await fails(get({...owner,actorType:"agent",agentId:"omy"},"account",id),"forbidden");
    await fails(get(owner,"task",id),"validation_failed");
    const {id:deleted,version}=await result<{id:string;version:number}>(owner,"account.create",{name:"Gone Hall"});
    await result(owner,"account.delete",{id:deleted,version});
    await fails(get(owner,"account",deleted),"not_found");
  });
  it("keeps templates private to one person and workspace, checks versions and keeps their text out of the audit log",async()=>{
    const owner=await actor(OWNER);
    const object="account";
    const deck={theme:"violet",footer:"",slides:[{kind:"text",title:"Private title",body:"{{name}}"}]};
    const saved=await result<{id:string;version:number}>(owner,"presentation.save_template",{object,name:"Mine",deck});
    await fails(run(owner,"presentation.save_template",{object,name:"MINE",deck}),"conflict");
    await fails(run(owner,"presentation.save_template",{object,name:"Bad",deck:{...deck,slides:[{kind:"html",title:"x"}]}}),"validation_failed");
    expect(await result(owner,"presentation.templates",{object})).toEqual({items:[{...saved,name:"Mine",shared:false}]});
    expect(await result(owner,"presentation.template",{object,id:saved.id})).toEqual({...saved,deck});
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"other@example.test",display_name:"Other",role:"admin"});
    const other=await actor(user_id);
    expect(await result(other,"presentation.templates",{object})).toEqual({items:[]});
    await fails(run(other,"presentation.template",{object,id:saved.id}),"not_found");
    await fails(run(other,"presentation.remove_template",{object,...saved}),"conflict");
    expect((await app.query("select id from presentation_templates")).rows).toHaveLength(0);
    for(const [by,where,user] of [[other,tenant,OWNER],[owner,id(0x99b),OWNER]] as const)
      await expect(withActor(app,by,db=>db.query(`insert into presentation_templates(tenant_id,id,user_id,object_type,name,deck)
        values($1,$2,$3,'account','Private','{}')`,[where,id(0x99a),user]))).rejects.toMatchObject({code:"42501"});
    const changed=await result<{id:string;version:number}>(owner,"presentation.save_template",{...saved,object,name:"Mine",deck});
    await fails(run(owner,"presentation.save_template",{...saved,object,name:"Stale",deck}),"conflict");
    await result(owner,"presentation.remove_template",{object,...changed});
    const audit=JSON.stringify((await su.query("select data from audit_log where command like 'presentation.%template'")).rows);
    expect(audit).not.toContain("Private title");
    expect(audit).not.toContain("Mine");
  });
  it("lets administrators share a template with the workspace and everyone else only use it",async()=>{
    const owner=await actor(OWNER);
    const object="account",deck={theme:"forest",footer:"",slides:[{kind:"cover",title:"{{name}}",subtitle:""}]};
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"rep@example.test",display_name:"Rep",role:"sales_rep"});
    const rep=await actor(user_id);
    await fails(run(rep,"presentation.save_template",{object,name:"House style",shared:true,deck}),"forbidden");
    const shared=await result<{id:string;version:number}>(owner,"presentation.save_template",{object,name:"House style",shared:true,deck});
    await fails(run(owner,"presentation.save_template",{object,name:"house STYLE",shared:true,deck}),"conflict");
    expect(await result(rep,"presentation.templates",{object})).toEqual({items:[{...shared,name:"House style",shared:true}]});
    expect(await result(rep,"presentation.template",{object,id:shared.id})).toMatchObject({deck});
    // A private template may use the same name, and a private save never touches the shared one.
    await result(rep,"presentation.save_template",{object,name:"House style",deck});
    await fails(run(rep,"presentation.save_template",{object,...shared,name:"Taken",deck}),"conflict");
    await fails(run(rep,"presentation.remove_template",{object,...shared}),"conflict");
    await expect(withActor(app,rep,db=>db.query(`insert into presentation_templates(tenant_id,id,object_type,name,deck)
      values($1,$2,'account','Forced','{}')`,[tenant,id(0x99c)]))).rejects.toMatchObject({code:"42501"});
    expect((await withActor(app,rep,db=>db.query("update presentation_templates set name='Forced' where id=$1",[shared.id]))).rowCount).toBe(0);
    const outsider=await loadActor(app,{tenantId:(await su.query<{id:string}>("select id from tenants where name='Other'")).rows[0]!.id,userId:OUTSIDER});
    expect(await result(outsider!,"presentation.templates",{object})).toEqual({items:[]});
    const noAccounts={...rep,permissions:new Set(["contact:read:all"]) as unknown as ActorContext["permissions"]};
    await fails(run(noAccounts,"presentation.templates",{object}),"forbidden");
    await result(owner,"presentation.remove_template",{object,...shared});
  });
  it("accepts only embedded PNG and JPEG images that the slides can find",async()=>{
    const owner=await actor(OWNER);
    const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const save=(data:string,image:string|null="i1")=>run(owner,"presentation.save_template",{object:"account",name:"Images "+data.length+image,
      deck:{theme:"violet",footer:"",images:{i1:{data,w:1,h:1}},slides:[{kind:"image",title:"",body:"",image,side:"left"}]}});
    expect((await save(png)).status).toBe("executed");
    for(const bad of ["https://example.test/a.png","data:image/svg+xml;base64,PHN2Zz4=",png.replace("png","jpeg"),png+'" onload="x',"data:image/png;base64,iVBORw0KGgo"+"A".repeat(420_000)])await fails(save(bad),"validation_failed");
    await fails(save(png,"i2"),"validation_failed");
    await fails(save(png,"constructor"),"validation_failed");
  });
});
