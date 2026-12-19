import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, withActor, verifyAuditChain, runCommand, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processWorkflowRuns } from "../src/workflows.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const dbName = `terr_flows_${Date.now()}`;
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
  return runCommand(app, registry, typeof by === "string" ? await actor(by) : by, command, input);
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

type Saved={id:string;number:number;version:number};
type Run={id:string;status:string;error:string|null;step:number;results:unknown[]};
const repTask={type:"task",fields:{subject:{field:"name"},priority:{value:"high"}}};
const update={type:"update",fields:{industry:{value:"Active"}}};
function draft(name:string,steps:unknown[],trigger:unknown={type:"record_created"},filters:unknown[]=[],run_as=OWNER){
  return {api_name:name,label:{en:name},object:"account",run_as,definition:{trigger,filters,steps}};
}
const activate=async(d:ReturnType<typeof draft>)=>{
  const saved=await result<Saved>(OWNER,"workflow.save",{draft:d});
  const check=await result<{valid:boolean;issues:string[];hash:string}>(OWNER,"workflow.check",d);
  expect(check.issues).toEqual([]);
  return result<Saved>(OWNER,"workflow.activate",{id:saved.id,version:saved.version,confirm:true,hash:check.hash});
};
const runs=async(id:string)=>(await result<{items:Run[]}>(OWNER,"workflow.runs",{id})).items;
const tick=()=>processWorkflowRuns(system,app,registry);
const stop=()=>result(OWNER,"workflow.stop_all",{confirm:true});
const counts=async()=> (await su.query(`select (select count(*) from tasks) tasks,(select count(*) from audit_log) audit,
  (select count(*) from outbox) events,(select count(*) from workflow_runs) runs`)).rows[0];
describe("W1 workflows",()=>{
  it("previews real steps with no changes to records, audit, events or run history",async()=>{
    const record=await result(OWNER,"account.create",{name:"Preview only"});
    const before=await counts();
    const d=draft("preview",[repTask,update]);
    const preview=await result(OWNER,"workflow.preview",{draft:d,record_id:record.id});
    expect(preview).toMatchObject({status:"matched",changes:{industry:"Active"},steps:[{status:"done"},{status:"done"}]});
    expect(await counts()).toEqual(before);
    expect((await result(OWNER,"account.get",{id:record.id})).industry).not.toBe("Active");
    await fails(run(OWNER,"workflow.preview",{draft:{...d,run_as:REP},record_id:record.id}),"not_found");
    expect(await counts()).toEqual(before);
  });
  it("executes under the named member exactly once across two workers and keeps the live version immutable",async()=>{
    const d=draft("create_task",[repTask,update],undefined,[],REP);
    const w=await activate(d);
    const rec=await result(REP,"account.create",{name:"Synthetic one"});
    expect((await runs(w.id))[0]?.status).toBe("queued");
    await result(OWNER,"workflow.save",{draft:draft("create_task",[{type:"activity",fields:{type:{value:"note"},body:{value:"Later"}}}]),ref:{id:w.id,version:w.version}});
    await Promise.all([tick(),tick()]);
    await tick();
    const history=await runs(w.id);
    expect(history).toMatchObject([{status:"done",step:2,number:1}]);
    expect(await count("tasks")).toBe(1);
    expect((await result(REP,"account.get",{id:rec.id})).industry).toBe("Active");
    const log=(await su.query("select user_id,workflow_id,workflow_version,workflow_run_id from audit_log where command='task.create'")).rows;
    expect(log).toEqual([{user_id:REP,workflow_id:w.id,workflow_version:1,workflow_run_id:history[0]!.id}]);
    expect((await verifyAuditChain(system,T1)).ok).toBe(true);
    await stop();
  });
  it("does not trigger on unrelated edits and breaks recursive updates with no old record values in queue",async()=>{
    const row=await result(OWNER,"account.create",{name:"Loop",industry:"Before"});
    const w=await activate(draft("on_change",[update],{type:"field_changed",fields:["industry"]},[
      {field:"industry",op:"eq",value:"Before",previous:true},{field:"industry",op:"eq",value:"Queue"}
    ]));
    const a=await result(OWNER,"account.update",{id:row.id,version:row.version,country:"DE"});
    expect(await runs(w.id)).toHaveLength(0);
    await result(OWNER,"account.update",{id:row.id,version:a.version,industry:"Queue"});
    await tick();
    expect((await runs(w.id)).map(r=>r.status).sort()).toEqual(["blocked","done"]);
    expect(JSON.stringify((await su.query("select * from workflow_runs where workflow_id=$1",[w.id])).rows)).not.toMatch(/Before|Queue/);
    await stop();
  });
  it("reports step failure without duplicating earlier actions on retry, and cancels outstanding work",async()=>{
    const w=await activate(draft("retry_me",[repTask,{type:"update",fields:{parent_account_id:{value:id(100)}}}]));
    const before=await count("tasks");
    await result(OWNER,"account.create",{name:"Retry object"});
    await tick();await tick();
    const [failure]=await runs(w.id);
    expect(failure).toMatchObject({status:"failed",step:1});
    await result(OWNER,"workflow.retry",{id:failure!.id,confirm:true});
    await tick();
    expect(await count("tasks")).toBe(before+1);
    await result(OWNER,"account.create",{name:"Cancelled object"});
    await stop();await tick();
    expect((await runs(w.id))[0]?.status).toBe("cancelled");
  });
  it("pauses on a permission change and on lost membership before the step",async()=>{
    for(const mode of ["change","leave"]){
      const w=await activate(draft("lost_"+mode,[repTask],undefined,[],REP));
      await result(REP,"account.create",{name:"Lost "+mode});
      if(mode==="change")await su.query("update memberships set role='read_only' where user_id=$1",[REP]);
      else await su.query("delete from memberships where user_id=$1",[REP]);
      const tasks=await count("tasks");
      await tick();
      expect((await runs(w.id))[0]?.status).toBe("failed");
      expect((await result(OWNER,"workflow.get",{id:w.id})).status).toBe("paused");
      expect(await count("tasks")).toBe(tasks);
      await su.query(`insert into memberships(tenant_id,user_id,role) values($1,$2,'sales_rep')
        on conflict(tenant_id,user_id) do update set role='sales_rep'`,[T1,REP]);
      await stop();
    }
  });
  it("queues a manual run once, verifies both users, and rejects stale records",async()=>{
    const w=await activate(draft("manual_follow_up",[repTask],{type:"manual"},[],REP));
    const rec=await result(REP,"account.create",{name:"Manual record"});
    const other=await result(OWNER,"account.create",{name:"Other record"});
    const input={id:w.id,version:w.version,object:"account",record_id:rec.id,record_version:rec.version,request_id:id(777),confirm:true};
    expect(await runs(w.id)).toHaveLength(0);
    await fails(run(REP,"workflow.manual",input),"forbidden");
    await fails(run(OWNER,"workflow.manual",{...input,record_id:other.id}),"not_found");
    await fails(run(OWNER,"workflow.manual",{...input,record_version:999}),"conflict");
    const a=await result(OWNER,"workflow.manual",input);
    expect(await result(OWNER,"workflow.manual",input)).toEqual(a);
    await tick();
    expect(await runs(w.id)).toMatchObject([{status:"done",number:1}]);
    await stop();
  });
  it("claims a due clock once across workers and limits records to the named member",async()=>{
    await result(REP,"account.create",{name:"Clock test one"});
    await result(OWNER,"account.create",{name:"Clock test hidden"});
    for(const trigger of [{type:"scheduled",frequency:"daily",day:1,hour:8,minute:0},
      {type:"date_reached",field:"created_at",offset:0,hour:9,minute:0}]){
      const flow=await activate(draft("on_"+trigger.type,[repTask],trigger,[{field:"name",op:"starts",value:"Clock test"}],REP));
      expect(await runs(flow.id)).toHaveLength(0);
      await su.query("update workflows set next_at=now() where id=$1",[flow.id]);
      await Promise.all([tick(),tick()]);
      await tick();
      expect(await runs(flow.id)).toMatchObject([{status:"done"}]);
      expect((await su.query("select next_at>now() future from workflows where id=$1",[flow.id])).rows[0].future).toBe(true);
      await stop();
    }
  });
  it("rejects unknown actions, hidden fields, agents, manual worker calls and cross-tenant reads",async()=>{
    const d=draft("bad",[repTask]);
    for(const type of ["delete","approve","share","fetch","send","code","merge"]){
      await fails(run(OWNER,"workflow.save",{draft:draft("bad",[{type}])}),"validation_failed");
    }
    const owner=await actor(OWNER);
    await fails(run({...owner,actorType:"agent",agentId:"omy"},"workflow.save",{draft:d}),"forbidden");
    await fails(run({...owner,actorType:"oauth_client"},"workflow.activate",{id:id(2),version:1,confirm:true,hash:"0".repeat(64)}),"forbidden");
    await fails(run(REP,"workflow.list",{}),"forbidden");
    await fails(run(OWNER,"workflow.advance",{}),"forbidden");
    expect((await result(OWNER,"workflow.check",draft("bad",[repTask],undefined,[],VIEWER))).valid).toBe(false);
    expect((await result(OWNER,"workflow.check",draft("bad",[update],undefined,[{field:"missing",op:"filled"}]))).valid).toBe(false);
    for(const table of ["workflows","workflow_versions","workflow_runs"]){
      expect((await app.query(`select * from ${table}`)).rowCount).toBe(0);
      for(const context of [{...owner,tenantId:id(99)},await actor(REP)]){
        await withActor(app,context,async db=>expect((await db.query(`select * from ${table}`)).rowCount).toBe(0));
      }
    }
    await expect(withActor(app,owner,db=>db.query(`insert into workflows(tenant_id,id,api_name,object_type,created_by)
      values($1,$2,'elsewhere','account',$3)`,[id(99),id(1),OWNER]))).rejects.toMatchObject({code:"42501"});
    await expect(app.query("update workflow_versions set number=5")).rejects.toMatchObject({code:"42501"});
    await expect(system.query("select definition from workflow_versions")).rejects.toMatchObject({code:"42501"});
  });
});
