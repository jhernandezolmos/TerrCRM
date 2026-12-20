/**
 * Members (D12, D5 §2.1) on a REAL Postgres: tenant admins invite, change and remove people; a new person gets a
 * one-time link that never reaches the audit log; an existing account gets no link (no admin can set someone else's
 * password); only owners make or remove owners; a tenant always keeps one; agents and non-admins are refused.
 */
import type { ActorContext, CommandOutcome, CommandServices } from "@terr/core";
import { createTenant, grantPlatformAdmin, loadActor, migrate, withActor, runCommand, setTenantLimit } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_members_${Date.now()}`;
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

describe("members (D12)", () => {
  it("invites a new person once: the link goes to the admin, never to the audit log or the event", async () => {
    const owner = await actor(OWNER);
    const out = await result(owner, "member.invite", { email: "Ana@Club.example", display_name: "Ana Ruiz", role: "sales_rep" });
    expect(out).toMatchObject({ created: true, invite_token: expect.stringMatching(/^secret-invite-token-/) });
    const ana = out.user_id as string;
    expect((await actor(ana)).role).toBe("sales_rep");
    const logged = JSON.stringify((await su.query("select data from audit_log where command = 'member.invite'")).rows);
    const events = JSON.stringify((await su.query("select payload from outbox where type = 'member.invited'")).rows);
    expect(logged).not.toContain("secret-invite-token");
    expect(logged).not.toContain("ana@club.example");
    expect(events).not.toContain("secret-invite-token");
    await fails(run(owner, "member.invite", { email: "ana@club.example", display_name: "Ana", role: "sales_rep" }), "conflict");
    const list = await result<{ items: { email: string; role: string }[] }>(owner, "member.list", {});
    expect(list.items.map((m) => [m.email, m.role])).toEqual([
      ["ana@club.example", "sales_rep"],
      ["owner@x.test", "owner"],
    ]);
  });

  it("adds an existing account without a link", async () => {
    const out = await result(await actor(OWNER), "member.invite", { email: "outsider@x.test", display_name: "Whatever", role: "sales_manager" });
    expect(out).toEqual({ user_id: OUTSIDER, created: false });
    expect((await actor(OUTSIDER)).role).toBe("sales_manager");
    await result(await actor(OWNER), "member.remove", { user_id: OUTSIDER });
    expect(await loadActor(app, { tenantId: tenant, userId: OUTSIDER })).toBeFalsy();
  });

  it("refuses agent roles, unknown roles and teams, non-admins, agents, and the users limit", async () => {
    const owner = await actor(OWNER);
    await fails(run(owner, "member.invite", { email: "b@x.test", display_name: "B", role: "agent_researcher" }), "validation_failed");
    await fails(run(owner, "member.invite", { email: "b@x.test", display_name: "B", role: "nope" }), "validation_failed");
    await fails(run(owner, "member.invite", { email: "b@x.test", display_name: "B", role: "sales_rep", team_ids: [id(0xdead)] }), "validation_failed");
    await fails(run({ ...owner, actorType: "agent", agentId: "omy" }, "member.list", {}), "forbidden");
    const anaId = (await su.query<{ id: string }>("select id from users where email = 'ana@club.example'")).rows[0]!.id;
    const ana = await actor(anaId);
    await fails(run(ana, "member.list", {}), "forbidden");
    await fails(run(ana, "member.invite", { email: "c@x.test", display_name: "C", role: "sales_rep" }), "forbidden");
    await setTenantLimit(system, OWNER, tenant, "users", 2);
    await fails(run(owner, "member.invite", { email: "d@x.test", display_name: "D", role: "sales_rep" }), "conflict");
    await setTenantLimit(system, OWNER, tenant, "users", null);
  });

  it("only owners make or remove owners; a tenant keeps one", async () => {
    const owner = await actor(OWNER);
    const { user_id: bea } = await result<{ user_id: string }>(owner, "member.invite", { email: "bea@club.example", display_name: "Bea", role: "admin" });
    const beaActor = await actor(bea);
    // An admin manages people, but not owners.
    const { user_id: carl } = await result<{ user_id: string }>(beaActor, "member.invite", { email: "carl@club.example", display_name: "Carl", role: "sales_rep" });
    await fails(run(beaActor, "member.set_role", { user_id: carl, role: "owner" }), "forbidden");
    await fails(run(beaActor, "member.remove", { user_id: OWNER }), "forbidden");
    await fails(run(beaActor, "member.invite", { email: "dora@club.example", display_name: "Dora", role: "owner" }), "forbidden");
    // The last owner cannot step down or be removed.
    await fails(run(owner, "member.set_role", { user_id: OWNER, role: "admin" }), "conflict");
    await fails(run(owner, "member.remove", { user_id: OWNER }), "conflict");
    // With a second owner, the first may step down.
    await result(owner, "member.set_role", { user_id: bea, role: "owner" });
    expect(await result(owner, "member.set_role", { user_id: OWNER, role: "admin" })).toMatchObject({ role: "admin" });
    await fails(run(await actor(OWNER), "member.remove", { user_id: bea }), "forbidden");
    await result(await actor(bea), "member.set_role", { user_id: OWNER, role: "owner" });
    expect((await su.query("select count(*)::int as n from audit_log where command like 'member.%'")).rows[0].n).toBeGreaterThanOrEqual(7);
  });
});

describe("access administration",()=>{
  it("applies roles, teams, additive sets and field rules to a fresh actor, and rejects stale or unsafe edits",async()=>{
    const owner=await actor(OWNER);
    const make=(kind:string,api_name:string)=>result<{id:string}>(owner,"access.create",{kind,api_name,label:{en:api_name}});
    const role=await make("role","inside_sales");
    const team=await make("team","west");
    const set=await make("set","view_phone");
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"access@example.test",display_name:"Test access",role:"inside_sales"});
    const record=await result<{id:string}>(owner,"account.create",{name:"Access test",phone:"000"});
    await fails(run(await actor(user_id),"account.get",{id:record.id}),"forbidden");
    const base={id:role.id,object:"account",permissions:[{action:"read",previous:null,scope:"all"}],fields:[{field:"phone",access:"hidden",previous:null}]};
    await result(owner,"access.configure",base);
    await fails(run(owner,"access.configure",base),"conflict");
    await fails(run(owner,"access.configure",{...base,object:"tenant"}),"validation_failed");
    await fails(run(owner,"access.configure",{id:role.id,object:"account",fields:[{field:"id",access:"hidden",previous:null}]}),"validation_failed");
    await fails(run(owner,"access.configure",{...base,permissions:[{action:"admin",previous:null,scope:"all"}]}),"validation_failed");
    await result(owner,"member.set_role",{user_id,team_ids:[team.id],previous_team_ids:[]});
    await fails(run(owner,"member.set_role",{user_id,team_ids:[],previous_team_ids:[]}),"conflict");
    expect((await actor(user_id)).teamIds).toContain(team.id);
    const get=async()=>result(await actor(user_id),"account.get",{id:record.id});
    expect(await get()).not.toHaveProperty("phone");
    await result(owner,"access.configure",{id:set.id,object:"account",fields:[{field:"phone",access:"read",previous:null}]});
    await result(owner,"access.assign",{id:set.id,user_id,granted:true});
    expect(await get()).toMatchObject({phone:"000"});
    await result(owner,"access.assign",{id:set.id,user_id,granted:false});
    expect(await get()).not.toHaveProperty("phone");
    await fails(run(await actor(user_id),"access.assign",{id:set.id,user_id,granted:true}),"forbidden");
    await fails(run({...owner,actorType:"agent",agentId:"omy"},"access.list",{}),"forbidden");
    const {profiles}=await result<{profiles:{api_name:string;id:string}[]}>(owner,"access.list",{});
    expect(profiles.some(p=>p.api_name.startsWith("agent_"))).toBe(false);
    await fails(run(owner,"access.configure",{...base,id:profiles.find(p=>p.api_name==="admin")!.id}),"forbidden");
    await fails(run(owner,"access.assign",{id:role.id,user_id,granted:true}),"validation_failed");
  });
});

describe("workspace controls",()=>{
  it("applies standard-object sharing changes with a version check and keeps audit payloads private", async()=>{
    const owner=await actor(OWNER);
    const list=()=>result<{items:{api_name:string;version?:number;sharing_default:string}[]}>(owner,"object.list",{});
    const account=async()=>(await list()).items.find(o=>o.api_name==="account")!;
    const original=await account();
    const settings={api_name:"account",version:original.version??0,label:{en:"Organizations"},sharing_default:"team_read"};
    await result(owner,"object.configure_standard",settings);
    expect(await account()).toMatchObject({sharing_default:"team_read",display_label:"Organizations"});
    await fails(run(owner,"object.configure_standard",settings),"conflict");
    const {id}=await result<{id:string}>(owner,"account.create",{name:"Private workspace test"});
    expect(await result(owner,"ai_exclusion.get",{object:"account",id})).toMatchObject({excluded:false,editable:true});
    await result(owner,"ai_exclusion.set",{object:"account",id,excluded:true});
    expect(await result(owner,"ai_exclusion.get",{object:"account",id})).toMatchObject({excluded:true});
    const first=await result<{items:{seq:string}[];next:string}>(owner,"audit.list",{limit:1});
    expect(first.items).toHaveLength(1);
    expect(first.items[0]).not.toHaveProperty("data");
    expect(first.next).toBeTruthy();
    const older=await result<{items:{seq:string}[]}>(owner,"audit.list",{before:first.next,limit:1});
    expect(Number(older.items[0]?.seq)).toBeLessThan(Number(first.next));
    const matches=await result<{items:{command:string}[]}>(owner,"audit.list",{command:"object.configure"});
    expect(matches.items.map(r=>r.command)).toEqual(["object.configure_standard"]);
    await fails(run({...owner,actorType:"oauth_client"},"audit.list",{}),"forbidden");
    await fails(run({...owner,actorType:"agent",agentId:"omy"},"object.configure_standard",settings),"forbidden");
    const rep={...owner,permissions:new Set(["account:read:own"] as const)};
    await fails(run(rep,"audit.list",{}),"forbidden");
    await fails(run(rep,"object.configure_standard",settings),"forbidden");
  });
});

describe("record layouts",()=>{
  it("isolates layout writes, filters field names, checks versions and falls back by record type",async()=>{
    const owner=await actor(OWNER);
    const input={object:"account",sections:[{title:"Overview",fields:["name","phone"]}],panels:["tasks"],version:0};
    const layout=await result<{id:string;version:number}>(owner,"layout.save",input);
    expect(layout.version).toBe(1);
    await fails(run(owner,"layout.save",input),"conflict");
    const updated=await result<{id:string;version:number}>(owner,"layout.save",{...input,...layout,panels:["activities"]});
    await fails(run(owner,"layout.save",{...input,...layout}),"conflict");
    await fails(run(owner,"layout.save",{...input,...updated,sections:[{title:"Bad",fields:["id"]}]}),"validation_failed");
    const rep:ActorContext={...owner,permissions:new Set(["account:read:own"]),fieldRules:new Map([["account.phone","hidden"]])};
    const view=await result(rep,"layout.get",{object:"account",record_type_id:id(123)});
    expect(view).toMatchObject({inherited:true,layout:{panels:["activities"],sections:[{title:"Overview",fields:["name"]}]}});
    await fails(run(rep,"layout.save",input),"forbidden");
    await fails(run({...owner,actorType:"agent",agentId:"omy"},"layout.get",{object:"account"}),"forbidden");
    expect((await app.query("select id from record_layouts")).rows).toHaveLength(0);
    const other=await createTenant(system,OWNER,{name:"Other layouts",ownerUserId:OWNER});
    await withActor(app,{...owner,tenantId:other},async db=>{
      expect((await db.query("select id from record_layouts")).rows).toHaveLength(0);
    });
    await expect(withActor(app,owner,db=>db.query(`insert into record_layouts(tenant_id,id,object_type,sections,panels)
      values($1,$2,'account','[]','{}')`,[other,id(123)]))).rejects.toMatchObject({code:"42501"});
    await expect(withActor(app,rep,db=>db.query(`insert into record_layouts(tenant_id,id,object_type,sections,panels)
      values($1,$2,'contact','[]','{}')`,[tenant,id(125)]))).rejects.toMatchObject({code:"42501"});
    await fails(run(owner,"layout.reset",layout),"conflict");
    await result(owner,"layout.reset",updated);
    expect(await result(owner,"layout.get",{object:"account"})).toMatchObject({layout:null});
  });
});

describe("private list views and server queries",()=>{
  it("orders the complete result, paginates ties and empty values, and combines scopes, text and typed filters",async()=>{
    const owner=await actor(OWNER);
    const object="account";
    const query=(criteria:object,after?:string)=>result<{items:{name:string}[];next?:string}>(owner,"view.query",{object,criteria,limit:2,after});
    for(const [suffix,employee_count] of [["First",50],["Third",2],["Second",2],["Last",undefined]] as const){
      await result(owner,"account.create",{name:"Views "+suffix,industry:"Indoor",employee_count});
    }
    const criteria={q:"Views",scope:"mine",filters:[{field:"industry",op:"contains",value:"door"}],sort:{field:"employee_count",direction:"asc"}};
    const page=await query(criteria);
    expect(page.items.map(v=>v.name)).toEqual(["Views Third","Views Second"]);
    const next=await query(criteria,page.next);
    expect(next.items.map(v=>v.name)).toEqual(["Views First","Views Last"]);
    expect(next.next).toBeNull();
    expect((await query({...criteria,filters:[{field:"employee_count",op:"gt",value:"7"}]})).items.map(v=>v.name)).toEqual(["Views First"]);
    expect((await query({...criteria,filters:[{field:"name",op:"contains",value:"%' OR 1=1 --"}]})).items).toHaveLength(0);
    const restricted:ActorContext={...owner,fieldRules:new Map([["account.industry","hidden"],["account.name","hidden"]])};
    await fails(run(restricted,"view.query",{object,criteria}),"validation_failed");
    await fails(run(restricted,"view.query",{object,criteria:{sort:{field:"industry",direction:"asc"}}}),"validation_failed");
    expect(await result(restricted,"view.query",{object,criteria:{q:"Views"}})).toMatchObject({items:[]});
    await fails(run(owner,"view.query",{object,criteria:{sort:{field:"id, pg_sleep(1)",direction:"asc"}}}),"validation_failed");
    await fails(run({...owner,actorType:"oauth_client"},"view.query",{object,criteria}),"forbidden");
    const saved=await result<{id:string;version:number}>(owner,"view.save",{object,name:"My list",criteria});
    await fails(run(owner,"view.save",{object,name:"MY LIST",criteria}),"conflict");
    expect(await result(owner,"view.list",{object})).toMatchObject({items:[{...saved,name:"My list",criteria}]});
    expect(await result(restricted,"view.list",{object})).toMatchObject({items:[{criteria:null}]});
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"views@example.test",display_name:"Test viewer",role:"admin"});
    const other=await actor(user_id);
    expect(await result(other,"view.list",{object})).toEqual({items:[]});
    await fails(run(other,"view.remove",{object,...saved}),"conflict");
    expect((await app.query("select id from saved_views")).rows).toHaveLength(0);
    await expect(withActor(app,other,db=>db.query(`insert into saved_views(tenant_id,id,user_id,object_type,name,criteria)
        values($1,$2,$3,'account','Private','{}')`,[tenant,id(0x99a),OWNER]))).rejects.toMatchObject({code:"42501"});
    await expect(withActor(app,owner,db=>db.query(`insert into saved_views(tenant_id,id,user_id,object_type,name,criteria)
        values($1,$2,$3,'account','Private','{}')`,[id(0x99b),id(0x99c),OWNER]))).rejects.toMatchObject({code:"42501"});
    const changed=await result(owner,"view.save",{...saved,object,name:"My updated list",criteria});
    await fails(run(owner,"view.save",{...saved,object,name:"My stale list",criteria}),"conflict");
    await result(owner,"view.remove",{object,...changed});
    const audit=JSON.stringify((await su.query("select data from audit_log where command='view.save'")).rows);
    expect(audit).not.toContain("door");
    expect(audit).not.toContain("My list");
  });
});

describe("global search and record lookups",()=>{
  it("returns only display fields within visibility rules and never exposes the directory to agents",async()=>{
    const owner=await actor(OWNER);
    const {id:account}=await result(owner,"account.create",{name:"Juniper venue",website:"https://juniper.example"});
    await result(owner,"task.create",{subject:"Prepare Juniper quote"});
    await result(owner,"object.create",{api_name:"training_day",label:{en:"Training days"}});
    await result(owner,"record.create",{object:"training_day",name:"Juniper intro"});
    const q="Juniper";
    const found=await result<{items:{name:string}[]}>(owner,"search.global",{q});
    expect(found.items.map(r=>r.name)).toEqual(expect.arrayContaining(["Juniper venue","Prepare Juniper quote","Juniper intro"]));
    expect(JSON.stringify(found)).not.toContain("website");
    expect(await result(owner,"lookup.records",{object:"account",id:account})).toEqual({items:[{id:account,object:"account",name:"Juniper venue"}]});
    const rep:ActorContext={...owner,permissions:new Set(["account:read:all"]),fieldRules:new Map([["account.name","hidden"],["account.domain","hidden"]])};
    expect(await result(rep,"search.global",{q})).toEqual({items:[]});
    expect(JSON.stringify(await result(rep,"lookup.records",{object:"account",id:account}))).not.toContain("Juniper");
    await fails(run(rep,"lookup.records",{object:"task",q}),"forbidden");
    const directory=await result(owner,"lookup.directory",{kind:"user",id:OWNER});
    expect(JSON.stringify(directory)).not.toContain("@");
    await fails(run({...owner,actorType:"oauth_client"},"lookup.directory",{kind:"user"}),"forbidden");
  });
});

describe("browser data tools",()=>{
  it("intersects export scope with read and field permissions, escapes formulas and audits no values",async()=>{
    const owner=await actor(OWNER);
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"export@example.test",display_name:"Test export",role:"sales_rep"});
    const operator=await actor(user_id);
    const criteria={q:"Datatools"};
    const payload={object:"account",criteria,fields:["name","industry","phone"]};
    await result(owner,"account.create",{name:"Datatools North",industry:"Sport",phone:"12345"});
    await result(operator,"account.create",{name:"Datatools East",industry:"=SUM(3)",phone:"+4900012"});
    const own:ActorContext={...operator,permissions:new Set(["account:read:all","account:export:own"])};
    const csv=await result<{count:number;content:string}>(own,"data.export_csv",payload);
    expect(csv.count).toBe(1);
    expect(csv.content).toBe("name,industry,phone\r\nDatatools East,'=SUM(3),'+4900012\r\n");
    expect(await result({...own,permissions:new Set(["account:read:all","account:export:team"])},"data.export_csv",payload)).toMatchObject({count:1});
    expect(await result(owner,"data.export_csv",payload)).toMatchObject({count:2});
    const hidden:ActorContext={...owner,fieldRules:new Map([["account.phone","hidden"]])};
    await fails(run(hidden,"data.export_csv",payload),"validation_failed");
    await fails(run(operator,"data.export_csv",payload),"forbidden");
    await fails(run({...owner,permissions:new Set(["account:export:all"])},"data.export_csv",payload),"forbidden");
    await fails(run({...owner,actorType:"oauth_client"},"data.export_csv",payload),"forbidden");
    const audit=JSON.stringify((await su.query("select data from audit_log where command='data.export_csv'")).rows);
    expect(audit).toContain("count");
    expect(audit).not.toContain("Datatools");
    expect(audit).not.toContain("4900012");
  });
  it("preserves date-only values in details, lists and human exports",async()=>{
    const owner=await actor(OWNER);
    const object="task";
    const {id}=await result(owner,"task.create",{subject:"Daylight boundary",due_date:"2026-03-29"});
    expect(await result(owner,"task.get",{id})).toMatchObject({due_date:"2026-03-29"});
    const criteria={q:"Daylight"};
    expect(await result(owner,"view.query",{object,criteria})).toMatchObject({items:[{due_date:"2026-03-29"}]});
    expect(await result(owner,"data.export_csv",{object,criteria,fields:["due_date"]})).toMatchObject({content:"due_date\r\n2026-03-29\r\n"});
  });
  it("compares visible records with field filtering and keeps import reports private",async()=>{
    const owner=await actor(OWNER);
    const object="account";
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"data@example.test",display_name:"Test import",role:"sales_rep"});
    const rep=await actor(user_id);
    const hidden:ActorContext={...owner,fieldRules:new Map([["account.phone","hidden"]])};
    for(const name of ["Data group sample","DATA GROUP SAMPLE"])
      await result(owner,"account.create",{name,confirm_duplicate:true,phone:"987654"});
    const matches=await result<{items:{total:number;value:string;records:unknown[]}[]}>(hidden,"duplicate.groups",{object,field:"name"});
    const group=matches.items.find(g=>g.value.toLowerCase().includes("data group sample"));
    expect(group?.records).toHaveLength(2);
    expect(JSON.stringify(group)).not.toContain("987654");
    await fails(run({...owner,fieldRules:new Map([["account.name","hidden"]])},"duplicate.groups",{object,field:"name"}),"forbidden");
    await fails(run({...owner,actorType:"agent",agentId:"omy"},"duplicate.groups",{object,field:"name"}),"forbidden");
    expect((await result<{fields:string[]}>(hidden,"import.targets",{object})).fields).not.toContain("phone");
    const job=await result(owner,"import.preview",{object,content:"private_header\nSynthetic",file_name:"private_upload.csv",mapping:{columns:{private_header:"name"}}});
    expect(await result(owner,"import.recent",{object})).toMatchObject({items:[{id:job.id}]});
    expect(await result(rep,"import.recent",{object})).toMatchObject({items:[]});
    const audit=JSON.stringify((await su.query("select data from audit_log where command='import.preview'")).rows);
    expect(audit).not.toContain("private_header");
    expect(audit).not.toContain("private_upload");
  });
});

describe("agenda and calendar files",()=>{
  it("uses the current assignee, open status, date range and visible fields for the calendar",async()=>{
    const owner=await actor(OWNER);
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"calendar@example.test",display_name:"Test calendar",role:"sales_rep"});
    const rep=await actor(user_id);
    const date="2030-10-27";
    const range={period:"range",start:date,end:"2030-10-28"};
    const {id,version}=await result(owner,"task.create",{subject:"Meeting prep",assignee_id:user_id,due_date:date,due_time:"09:30"});
    await result(owner,"task.create",{subject:"Following day",due_date:range.end});
    expect(await result(owner,"task.agenda",range)).toMatchObject({items:[]});
    expect(await result(rep,"task.agenda",range)).toMatchObject({items:[{id,due_date:date}]});
    expect(await result(owner,"task.agenda",{...range,scope:"all"})).toMatchObject({items:[{id}]});
    const hidden:ActorContext={...owner,fieldRules:new Map([["task.subject","hidden"]])};
    expect(JSON.stringify(await result(hidden,"task.agenda",{...range,scope:"all"}))).not.toContain("Meeting prep");
    await fails(run({...owner,fieldRules:new Map([["task.due_date","hidden"]])},"task.agenda",range),"forbidden");
    await fails(run(owner,"task.agenda",{...range,end:"2031-02-01"}),"validation_failed");
    const ics={object:"task",id};
    expect((await result<{content:string}>(owner,"calendar.export",ics)).content).toContain("DTSTART:20301027T093000");
    expect((await result<{content:string}>(hidden,"calendar.export",ics)).content).not.toContain("Meeting prep");
    await fails(run(rep,"calendar.export",ics),"forbidden");
    await fails(run({...owner,actorType:"oauth_client"},"calendar.export",ics),"forbidden");
    await fails(run({...owner,actorType:"agent",agentId:"omy"},"task.agenda",range),"forbidden");
    await result(owner,"task.set_status",{id,version,status:"done"});
    expect(await result(rep,"task.agenda",range)).toMatchObject({items:[]});
    expect(await result(rep,"task.agenda",{...range,include_completed:true})).toMatchObject({items:[{status:"done"}]});
  });
  it("filters overdue and completed tasks before pagination and respects assignment and field rules",async()=>{
    const owner=await actor(OWNER);
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"tasks@example.test",display_name:"Test tasks",role:"sales_rep"});
    const rep=await actor(user_id);
    const task=(subject:string,due_date?:string)=>result(owner,"task.create",{subject,due_date,assignee_id:user_id});
    const {id,version}=await task("Yesterday","2032-03-01");
    await task("Today","2032-03-02");
    await task("No date");
    const overdue={period:"overdue",today:"2032-03-02",limit:1};
    expect(await result(rep,"task.agenda",overdue)).toMatchObject({items:[{id}],next:null});
    expect(await result(rep,"task.agenda",{...overdue,period:"backlog"})).toMatchObject({next:1});
    await result(rep,"task.complete",{id,version});
    expect(await result(rep,"task.agenda",overdue)).toMatchObject({items:[]});
    const completed={period:"completed"};
    expect(await result(rep,"task.agenda",completed)).toMatchObject({items:[{id,status:"done",completed_at:expect.anything()}]});
    const hidden=(key:string):ActorContext=>({...rep,fieldRules:new Map([["task."+key,"hidden"]])});
    await fails(run(hidden("status"),"task.agenda",completed),"forbidden");
    await fails(run(hidden("assignee_id"),"task.agenda",overdue),"forbidden");
    expect(JSON.stringify(await result(hidden("completed_at"),"task.agenda",completed))).not.toContain("completed_at");
    await fails(run(rep,"task.agenda",{period:"overdue"}),"validation_failed");
  });
  it("respects local day boundaries expressed as instants in activity queries",async()=>{
    const owner=await actor(OWNER);
    const {id}=await result(owner,"activity.create",{subject:"Club meeting",type:"meeting",occurred_at:"2032-03-01T23:15:00Z",duration_minutes:45});
    const range={start:"2032-03-02T00:00:00+01:00",end:"2032-03-03T00:00:00+01:00"};
    expect(await result(owner,"activity.agenda",range)).toMatchObject({items:[{id}]});
    expect(await result(owner,"activity.agenda",{...range,start:"2032-03-01T23:16:00Z"})).toMatchObject({items:[]});
    const {content}=await result<{content:string}>(owner,"calendar.export",{id,object:"activity"});
    expect(content).toContain("DTEND:20320302T000000Z");
    expect(content).not.toContain("ATTENDEE");
  });
});

describe("private dashboards and permission-aware summaries",()=>{
  it("keeps card settings private, versioned and out of the audit payload",async()=>{
    const owner=await actor(OWNER);
    const card={id:id(0xacc),name:"Private report title",object:"account",by:"industry",display:"bars"};
    const settings={show_actions:false,show_tasks:true,show_approvals:true,cards:[card]};
    expect(await result(owner,"dashboard.get",{})).toMatchObject({version:0,settings:{cards:[]}});
    expect(await result(owner,"dashboard.save",{settings,version:0})).toMatchObject({version:1});
    await fails(run(owner,"dashboard.save",{settings,version:0}),"conflict");
    expect(await result(owner,"dashboard.get",{})).toEqual({version:1,settings});
    await fails(run(owner,"dashboard.save",{settings:{...settings,cards:[card,card]},version:1}),"validation_failed");
    expect(await result(owner,"dashboard.save",{settings,version:1})).toMatchObject({version:2});
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"charts@example.test",display_name:"Chart viewer",role:"admin"});
    const other=await actor(user_id);
    expect(await result(other,"dashboard.get",{})).toMatchObject({version:0,settings:{cards:[]}});
    expect((await app.query("select id from dashboards")).rows).toHaveLength(0);
    expect((await withActor(app,other,db=>db.query("select id from dashboards"))).rows).toHaveLength(0);
    await expect(withActor(app,owner,db=>db.query("insert into dashboards(tenant_id,id,settings) values($1,$2,'{}')",[id(0x99b),OWNER]))).rejects.toMatchObject({code:"42501"});
    await fails(run({...owner,actorType:"oauth_client"},"dashboard.save",{version:2,settings}),"forbidden");
    const audit=JSON.stringify((await su.query("select data from audit_log where command='dashboard.save'")).rows);
    expect(audit).not.toContain(card.name);
  });

  it("rechecks fields and views on each run, separates currencies and excludes inaccessible rows",async()=>{
    const owner=await actor(OWNER);
    const object="account";
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"reporter@example.test",display_name:"Analyst",role:"admin"});
    const other=await actor(user_id);
    for(const [suffix,annual_revenue,annual_revenue_currency] of [["A","18.50","EUR"],["B","12.05","EUR"],["C","8.15","USD"],["D",undefined,undefined]] as const){
      await result(owner,"account.create",{name:"Hilltop "+suffix,industry:"Racquets",annual_revenue,annual_revenue_currency});
    }
    await result(other,"account.create",{name:"Hilltop E",industry:"Racquets",annual_revenue:"10.01",annual_revenue_currency:"EUR"});
    const criteria={q:"Hilltop",scope:"mine",filters:[{field:"industry",op:"eq",value:"Racquets"}]};
    const {id:view_id}=await result<{id:string}>(owner,"view.save",{object,criteria,name:"Report filter"});
    const query={object,view_id,by:"industry",metric:"annual_revenue"};
    const report=await result<{groups:{total:string|null}[]}>(owner,"report.run",query);
    expect(report).toMatchObject({count:4,currency:true,truncated:false,groups:[
      {label:"Racquets",records:2,total:"30.55",unit:"EUR",measured:2},
      {label:"Racquets",records:1,total:"8.15",unit:"USD",measured:1},
      {label:"Racquets",records:1,total:null,unit:null,measured:0}
    ]});
    const month=await result<{groups:{label:string}[]}>(owner,"report.run",{object,view_id,by:"created_at",interval:"month"});
    expect(month.groups[0]?.label).toMatch(/^\d{4}-\d{2}$/);
    await fails(run(other,"report.run",query),"not_found");
    await fails(run(owner,"report.run",{object,metric:"industry"}),"validation_failed");
    await fails(run(owner,"report.run",{object,by:"industry",interval:"month"}),"validation_failed");
    await fails(run({...owner,actorType:"oauth_client"},"report.run",query),"forbidden");
    const hidden:ActorContext={...owner,fieldRules:new Map([["account.annual_revenue_currency","hidden"]])};
    await fails(run(hidden,"report.run",query),"validation_failed");
    const available=await result<{items:{field:string;sum:boolean}[]}>(hidden,"report.fields",{object});
    expect(available.items.find(f=>f.field==="annual_revenue")?.sum).toBe(false);
    await fails(run({...owner,fieldRules:new Map([["account.industry","hidden"]])},"report.run",{object,view_id}),"validation_failed");
    const limited:ActorContext={...other,permissions:new Set(["account:read:own"])};
    const onlyMine=await result<{count:number}>(limited,"report.run",{object});
    const records=await result<{items:unknown[]}>(limited,"view.query",{object,criteria:{},limit:100});
    expect(onlyMine.count).toBe(records.items.length);
    await fails(run(limited,"report.run",{object,by:"owner_id"}),"forbidden");
    expect(await result(owner,"report.run",{object,by:"owner_id",view_id})).toMatchObject({groups:[{records:4}]});
  });
});

describe("record files",()=>{
  it("binds bytes to one readable parent, requires export scope, hides the data after deletion, and audits only identifiers and size",async()=>{
    const owner=await actor(OWNER);
    const {id:record_id}=await result<{id:string}>(owner,"account.create",{name:"Linden Grove"});
    const target={object:"account",record_id};
    const payload={...target,file_name:"draft-details.txt",base64:Buffer.from("Synthetic file for the access check").toString("base64")};
    const {id:file}=await result<{id:string}>(owner,"attachment.add",payload);
    const key={...target,id:file};
    expect(await result(owner,"attachment.list",target)).toMatchObject({editable:true,downloadable:true,items:[{id:file,file_name:payload.file_name,removable:true}]});
    expect(await result(owner,"attachment.download",key)).toMatchObject({base64:payload.base64});
    const {user_id}=await result<{user_id:string}>(owner,"member.invite",{email:"files@example.test",display_name:"File viewer",role:"sales_rep"});
    const rep=await actor(user_id);
    const restricted:ActorContext={...rep,permissions:new Set(["account:read:all","account:export:own","account:update:own"])};
    expect(await result(restricted,"attachment.list",target)).toMatchObject({downloadable:false,editable:false,items:[{removable:false}]});
    await fails(run(restricted,"attachment.download",key),"forbidden");
    await fails(run(restricted,"attachment.add",payload),"forbidden");
    await fails(run(restricted,"attachment.remove",{...key,confirm:true}),"forbidden");
    await fails(run({...rep,permissions:new Set(["account:read:all","account:update:all"])},"attachment.remove",{...key,confirm:true}),"not_found");
    await fails(run({...owner,actorType:"agent"},"attachment.add",payload),"forbidden");
    await fails(run({...owner,actorType:"oauth_client"},"attachment.list",target),"forbidden");
    await fails(run({...owner,actorType:"api_token"},"attachment.download",key),"forbidden");
    const {id:other}=await result(owner,"account.create",{name:"Linden Vista"});
    await fails(run(owner,"attachment.download",{...key,record_id:other}),"not_found");
    expect((await app.query("select id from record_attachments")).rows).toHaveLength(0);
    expect((await withActor(app,{...owner,actorType:"oauth_client"},db=>db.query("select id from record_attachments"))).rows).toHaveLength(0);
    await expect(withActor(app,owner,db=>db.query(`insert into record_attachments(tenant_id,id,object_type,record_id,file_name,media_type,content,uploaded_by)
      values($1,$2,'account',$3,'secret.txt','text/plain','a',app.user_id())`,[id(0x99b),id(0x99c),record_id]))).rejects.toMatchObject({code:"42501"});
    await result(owner,"account.delete",{id:record_id,version:1});
    await fails(run(owner,"attachment.download",key),"not_found");
    expect((await withActor(app,owner,db=>db.query("select id from record_attachments where id=$1",[file]))).rows).toHaveLength(0);
    await result(owner,"account.restore",{id:record_id,version:2});
    await fails(run(owner,"attachment.remove",key),"validation_failed");
    await result(owner,"attachment.remove",{...key,confirm:true});
    await fails(run(owner,"attachment.download",key),"not_found");
    for(const sql of ["select data from audit_log where command like 'attachment.%'","select payload from outbox where type like 'attachment.%'"]){
      const logged=JSON.stringify((await su.query(sql)).rows);
      expect(logged).toContain(file);
      expect(logged).not.toContain(payload.file_name);
      expect(logged).not.toContain(payload.base64);
    }
  });
});

describe("personal mail and calendar reads",()=>{
  it("limits the handoff to signed-in people, excludes agent surfaces and audits counts alone",async()=>{
    const owner=await actor(OWNER);
    const provider="google",state="x".repeat(43);
    const begin={provider,mail:true,calendar:false};
    const sample={mail:[{subject:"Private subject",from:"sample@example.test",received:"2026-03-01T10:00:00Z"}],calendar:[]};
    const mailCalendar:NonNullable<CommandServices["mailCalendar"]>={
      enabled:(id,p)=>id===tenant&&p===provider,
      begin:()=>({url:"https://accounts.example.test",state}),
      receive:()=>true,
      sample:async()=>sample,
      finish:async(source,value)=>{
        expect(source).toEqual({userId:OWNER,tenantId:tenant,provider});
        expect(value).toBe(state);
        return sample;
      }
    };
    const call=(by:ActorContext,name:string,input:unknown)=>runCommand(app,registry,by,"mail_calendar."+name,input,{},{services:{mailCalendar}});
    expect(await call(owner,"status",{})).toMatchObject({result:{providers:[{provider:"google",enabled:true},{provider:"microsoft",enabled:false}]}});
    await fails(run(owner,"mail_calendar.begin",begin),"forbidden");
    await fails(call(owner,"begin",{...begin,mail:false}),"validation_failed");
    await fails(call(owner,"begin",{...begin,provider:"microsoft"}),"forbidden");
    await fails(call(owner,"finish",{provider,state,code:"unexpected"}),"validation_failed");
    expect(await call(owner,"begin",begin)).toMatchObject({status:"executed",result:{state}});
    const blocked:ActorContext[]=[{...owner,actorType:"oauth_client"},{...owner,actorType:"agent"},{...owner,actorType:"api_token"},{...owner,permissions:new Set()}];
    for(const by of blocked){
      await fails(call(by,"begin",begin),"forbidden");
      await fails(call(by,"finish",{provider,state}),"forbidden");
    }
    expect(await call(owner,"finish",{provider,state})).toMatchObject({status:"executed",result:sample});
    const rows=(await su.query("select data from audit_log where command='mail_calendar.finish'")).rows;
    expect(rows).toHaveLength(1);
    const logged=JSON.stringify(rows);
    expect(logged).toContain('"messages":1');
    expect(logged).toContain('"appointments":0');
    for(const privateText of [state,"Private subject","sample@example.test"])expect(logged).not.toContain(privateText);
  });
});
