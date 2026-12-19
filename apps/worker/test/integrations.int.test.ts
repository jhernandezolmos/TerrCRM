import { encryptSecret, type ActorContext, type CommandOutcome } from "@terr/core";
import { loadActor, migrate, withActor, verifyAuditChain, runCommand, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { processIntegrationRuns } from "../src/integrations.js";
import type { GetPage } from "../src/inbound.js";
const key=randomBytes(32);
const services={sealInbound:(value:string,context:string)=>encryptSecret(key,value,context)};

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const dbName = `terr_sync_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP = id(0xa2);
const VIEWER = id(0xa3);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
let system: pg.Pool;
const registry = domainRegistry();

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: T1, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: string | ActorContext, command: string, input: unknown): Promise<CommandOutcome> {
  return runCommand(app, registry, typeof by === "string" ? await actor(by) : by, command, input, {}, {services});
}
async function result<T = Record<string, unknown>>(by: string | ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const count = async (table: string) => Number((await su.query(`select count(*)::int as n from ${table} where deleted_at is null`)).rows[0].n);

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
  await su.query(`insert into tenants (id, name) values ($1, 'one')`, [T1]);
  await seedDefaultRoles(su, T1);
  for (const [i, u] of [OWNER, REP, VIEWER].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  for (const [u, r] of [
    [OWNER, "owner"],
    [REP, "sales_rep"],
    [VIEWER, "read_only"],
  ] as const) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, '{}')", [T1, u, r]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

type Ref={id:string;version:number};
type Check=Ref&{valid:boolean;sample:{review:{hash:string;issues:string[]};report:{action:string}[]}};
type Report={status:string;next_row:number;rows_total:number;attempts:number;last_error:string|null;extra:number;report:{action:string;code?:string}[]};
const fakeToken=randomBytes(24).toString("hex");
const credentials={url:"https://vendor.example.test/file",token:fakeToken};
function config(name:string,transport:"upload"|"https"="upload"){
  return {api_name:name,label:{en:name},object:"account",run_as:REP,settings:{transport,format:"csv",basis:"non_personal",auth:transport==="https"?"api_key":"none"},
    mapping:{source:name,columns:{Key:"external_id",Company:"name"}}};
}
function sample(name:string,n=1){
  return "Key,Company\n"+Array.from({length:n},(_,i)=>`${name}${i},${name} Company ${i}`).join("\n")+"\n";
}
const check=(r:Ref,content:string)=>result<Check>(OWNER,"integration.check",{id:r.id,version:r.version,content});
async function activate(r:Ref,content:string){
  const tested=await check(r,content);
  expect(tested.sample.review.issues).toEqual([]);
  expect(tested.valid).toBe(true);
  return result<Ref>(OWNER,"integration.activate",{id:r.id,version:tested.version,hash:tested.sample.review.hash,confirm:true,acknowledge:true});
}
async function last(id:string){
  return (await result<{items:Report[]}>(OWNER,"integration.runs",{id})).items[0]!;
}
const queue=(r:Ref,content?:string)=>result(OWNER,"integration.queue",{...r,mode:content?"upload":"pull",content,confirm:true});
const tick=(get?:GetPage)=>processIntegrationRuns(system,app,registry,key,get??(async()=>{throw new Error("Missing test source");}));

describe("inbound connections, W4",()=>{
  it("only humans can configure or activate, uses the selected member, stages encrypted rows and resumes at each batch",async()=>{
    const draft=config("upload_test");
    for(const by of [REP,{...await actor(OWNER),actorType:"agent" as const}])await fails(run(by,"integration.save",{draft}),"forbidden");
    const saved=await result<Ref>(OWNER,"integration.save",{draft});
    await fails(run(OWNER,"integration.activate",{...saved,hash:"0".repeat(64),confirm:true}),"validation_failed");
    const bad=await check(saved,"Key,Company\n1,Alpha\n1,Beta\n");
    expect(bad.valid).toBe(false);
    const ref=await activate(bad,sample("Synthetic",26));
    expect(await count("accounts")).toBe(0);
    const file=sample("Synthetic",26);
    await queue(ref,file);
    await fails(queue(ref,file),"validation_failed");
    const raw=(await su.query("select payload_enc from integration_runs where integration_id=$1",[ref.id])).rows[0];
    expect(raw.payload_enc.startsWith("v1.")).toBe(true);
    expect(raw.payload_enc.includes("Synthetic")).toBe(false);
    await tick();
    expect(await last(ref.id)).toMatchObject({status:"queued",next_row:25,rows_total:26});
    await Promise.all([tick(),tick()]);
    expect(await last(ref.id)).toMatchObject({status:"done",next_row:26});
    expect(await count("accounts")).toBe(26);
    expect((await su.query("select id from accounts where owner_id=$1",[REP])).rowCount).toBe(26);
    expect((await su.query("select payload_enc from integration_runs where integration_id=$1",[ref.id])).rows[0].payload_enc).toBeNull();
    await queue(ref,file);await tick();await tick();
    expect((await last(ref.id)).report.every(r=>r.action==="skip")).toBe(true);
    const actions=await su.query("select user_id from audit_log where integration_id=$1 and command='account.create'",[ref.id]);
    expect(actions.rowCount).toBe(26);
    expect(actions.rows.every(a=>a.user_id===REP)).toBe(true);
    expect((await verifyAuditChain(su,T1)).ok).toBe(true);
  });
  it("checks source schema drift before writes, tolerates extra fields and never returns credentials in a report or audit",async()=>{
    const draft=config("json_feed","https");
    const settings={...draft.settings,format:"json",path:["items"],schedule:"hourly",cursor:{field:"seq",parameter:"after",kind:"integer"}};
    const saved=await result<Ref>(OWNER,"integration.save",{draft:{...draft,settings},connection:credentials});
    const body=(seq:number,v:unknown)=>JSON.stringify({items:[{seq,Key:v,Company:"Rally "+seq,Unmapped:"ignored"}]});
    const ref=await activate(saved,body(1,"a"));
    await su.query("update integrations set next_at=now() where id=$1",[ref.id]);
    let authorized=false;
    await tick(async(url,h)=>{authorized=h["x-api-key"]===fakeToken&&!url.search;return {status:200,text:body(1,"a")};});
    expect(authorized).toBe(true);
    expect(await last(ref.id)).toMatchObject({status:"done",extra:2});
    const before=await count("accounts");
    await queue(ref);
    let cursor="";
    await tick(async url=>{cursor=url.searchParams.get("after")??"";return {status:200,text:body(2,2)};});
    expect(cursor).toBe("1");
    expect(await count("accounts")).toBe(before);
    expect(await last(ref.id)).toMatchObject({status:"failed",last_error:"mapping_out_of_date"});
    const get=await result(OWNER,"integration.get",{id:ref.id});
    expect(get.status).toBe("paused");
    const visible=JSON.stringify([get,await result(OWNER,"integration.list",{}),await last(ref.id),
      (await su.query("select data from audit_log where command like 'integration.%'")).rows,
      (await su.query("select payload from outbox")).rows]);
    expect(visible.includes(fakeToken)||visible.includes(credentials.url)).toBe(false);
  });
  it("pauses after bounded retry and never follows a redirect",async()=>{
    const create=async(name:string)=>activate(await result<Ref>(OWNER,"integration.save",{draft:config(name,"https"),connection:credentials}),sample(name));
    const r=await create("retries");
    await queue(r);
    for(let n=0;n<3;n++){
      await su.query("update integration_runs set due_at=now() where integration_id=$1",[r.id]);
      await tick(async()=>({status:503,text:"unavailable"}));
      expect((await last(r.id)).status).toBe(n===2?"failed":"retrying");
    }
    const second=await create("redirect");
    await queue(second);
    let calls=0;
    await tick(async()=>{calls++;return {status:302,text:""};});
    expect(calls).toBe(1);
    expect(await last(second.id)).toMatchObject({status:"failed",last_error:"blocked"});
  });
  it("does not fetch private, metadata, credential-bearing or malformed addresses",async()=>{
    for(const url of ["https://127.0.0.1/","https://[::1]/","https://169.254.169.254/","https://192.168.3.4/",
      "https://u@public.test/","https://vendor.test/?key=x","https://v.local/","http://public.test/","https://vendor.test:8443/"]){
      await fails(run(OWNER,"integration.save",{draft:config("invalid","https"),connection:{url,token:fakeToken}}),"validation_failed");
    }
  });
  it("rechecks the actor after a network request, declines missing external ids and hides tenant metadata",async()=>{
    const draft=config("rights_check","https");
    const saved=await result<Ref>(OWNER,"integration.save",{draft:{...draft,mapping:{columns:{Company:"name"}}},connection:credentials});
    const initial=await check(saved,sample("Rights"));
    expect(initial.sample.review.issues.join(" ")).toContain("external ID");
    const updated=await result<Ref>(OWNER,"integration.save",{draft,ref:{id:saved.id,version:initial.version},connection:credentials});
    const ref=await activate(updated,sample("Rights"));
    await queue(ref);
    try{
      await tick(async()=>{
        await su.query("update memberships set role='read_only' where user_id=$1",[REP]);
        return {status:200,text:sample("Rights")};
      });
      expect((await last(ref.id)).status).toBe("failed");
      expect((await su.query("select id from accounts where source='rights_check'")).rowCount).toBe(0);
    }finally{await su.query("update memberships set role='sales_rep' where user_id=$1",[REP]);}
    for(const table of ["integrations","integration_runs"]){
      expect((await app.query("select id from "+table)).rows).toHaveLength(0);
      expect(await withActor(app,{...await actor(OWNER),tenantId:id(77)},async db=>(await db.query("select id from "+table)).rowCount)).toBe(0);
    }
    await expect(app.query("select id from inbound_contact_keys")).rejects.toMatchObject({code:"42501"});
    await expect(system.query("select endpoint_enc from integrations")).rejects.toMatchObject({code:"42501"});
    await fails(run(VIEWER,"integration.list",{}),"forbidden");
    await fails(run(OWNER,"integration.advance",{phase:"start"}),"forbidden");
  });
  it("prevents a source and duplicate aliases from re-creating an erased contact",async()=>{
    const d=config("members");
    const draft={...d,object:"contact",settings:{...d.settings,basis:"contract"},mapping:{source:"members",
      columns:{Key:"external_id",Last:"last_name",Email:"email"},defaults:{lawful_basis:"contract"}}};
    const body="Key,Last,Email\n1,Redwood,tree@example.test\n";
    const saved=await result<Ref>(OWNER,"integration.save",{draft});
    const checked=await check(saved,body);
    const input={id:saved.id,version:checked.version,hash:checked.sample.review.hash,confirm:true};
    await fails(run(OWNER,"integration.activate",input),"forbidden");
    const ref=await result<Ref>(OWNER,"integration.activate",{...input,acknowledge:true});
    await queue(ref,body);await tick();
    await queue(ref,body.replace("1,Redwood","2,Redwood"));await tick();
    const row=(await su.query("select id from contacts where external_id='1'")).rows[0];
    await result(OWNER,"dsr.erase",{contact_id:row.id,confirm:true});
    await queue(ref,body);await tick();
    expect((await last(ref.id)).report).toMatchObject([{action:"skip",code:"suppressed"}]);
    await queue(ref,body.replace("1,Redwood","2,Redwood"));await tick();
    expect((await last(ref.id)).report).toMatchObject([{action:"skip",code:"suppressed"}]);
    expect(await count("contacts")).toBe(0);
  });
});
