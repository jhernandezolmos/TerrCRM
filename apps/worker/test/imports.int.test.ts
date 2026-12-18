/**
 * CSV import (B7b, D23) on a REAL Postgres: the preview writes nothing and reports what the run will do; the run
 * creates through the record commands; the same file again changes nothing; external ids update; duplicates fill
 * empty fields only; bad rows go to an errors CSV and never spoil the rest; only signed-in people import; the file
 * is cleared after the run. Needs TERR_TEST_DATABASE_URL (see packages/db/test/rls.int.test.ts).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processImportJobs } from "../src/imports.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const dbName = `terr_imports_${Date.now()}`;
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

interface Job {
  id: string;
  status: string;
  counts: Record<string, number>;
  report: { row: number; action: string; id?: string; message?: string }[];
  has_file: boolean;
  has_errors_file: boolean;
  error: string | null;
}
/** preview -> worker -> status (as `by`). */
async function previewed(by: string, object: string, content: string, mapping: unknown): Promise<Job> {
  const p = await result<{ id: string }>(by, "import.preview", { object, file_name: "f.csv", content, mapping });
  expect(await processImportJobs(system, app, registry)).toBe(1);
  return result<Job>(by, "import.status", { object, id: p.id });
}
async function ran(by: string, object: string, previewId: string): Promise<Job> {
  const r = await result<{ id: string }>(by, "import.run", { object, preview_id: previewId });
  expect(await processImportJobs(system, app, registry, { batchRows: 2 })).toBe(1);
  return result<Job>(by, "import.status", { object, id: r.id });
}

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

const accountMap = { columns: { Id: "external_id", Company: "name", Web: "website", City: "billing_address.city", Notes: "" }, source: "legacy" };
const accounts = (rows: string[]) => ["Id;Company;Web;City;Notes", ...rows].join("\n") + "\n";

describe("CSV import (B7b)", () => {
  it("previews without writing, then runs; the same file again changes nothing", async () => {
    const file = accounts(["A1;Acme;https://acme.example;Madrid;x", "A2;Globex;;Berlin;", "A3;;;;no name"]);
    const preview = await previewed(REP, "account", file, accountMap);
    expect(preview.status).toBe("done");
    expect(preview.counts).toEqual({ create: 2, update: 0, skip: 0, error: 1 });
    expect(preview.report[2]).toMatchObject({ row: 3, action: "error" });
    expect(await count("accounts")).toBe(0);

    const job = await ran(REP, "account", preview.id);
    expect(job.counts).toEqual({ create: 2, update: 0, skip: 0, error: 1 });
    expect(job.has_errors_file).toBe(true);
    const acme = (await su.query("select name, domain, billing_address, source, external_id, owner_id from accounts where external_id = 'A1'")).rows[0];
    expect(acme).toMatchObject({ name: "Acme", domain: "acme.example", billing_address: { city: "Madrid" }, source: "legacy", owner_id: REP });
    // The run cleared the file; a second run of the same preview is refused.
    expect((await result<Job>(REP, "import.status", { object: "account", id: preview.id })).has_file).toBe(false);
    await fails(run(REP, "import.run", { object: "account", preview_id: preview.id }), "conflict");

    const errors = await result<{ csv: string }>(REP, "import.errors_csv", { object: "account", id: job.id });
    expect(errors.csv).toContain("Id;Company;Web;City;Notes;terr_error");
    expect(errors.csv).toContain("A3;;;;no name;");

    const again = await previewed(REP, "account", file, accountMap);
    expect(again.counts).toMatchObject({ create: 0, update: 0, skip: 2 });
    expect(again.report[0]).toMatchObject({ action: "skip", message: "unchanged" });
  });

  it("updates by external id and fills only empty fields of a duplicate", async () => {
    // A1 changes city; "Initech" exists already (made by hand) with a website, the file brings a city.
    await result(REP, "account.create", { name: "Initech", website: "https://initech.example" });
    const file = accounts(["A1;Acme;https://acme.example;Sevilla;", "X9;INITECH;https://other.example;Lisboa;"]);
    const job = await ran(REP, "account", (await previewed(REP, "account", file, accountMap)).id);
    expect(job.counts).toEqual({ create: 0, update: 2, skip: 0, error: 0 });
    expect((await su.query("select billing_address from accounts where external_id = 'A1'")).rows[0].billing_address).toEqual({ city: "Sevilla" });
    const initech = (await su.query("select website, billing_address, external_id from accounts where name = 'Initech'")).rows[0];
    expect(initech).toEqual({ website: "https://initech.example", billing_address: { city: "Lisboa" }, external_id: null });
  });

  it("imports contacts with a lawful basis and an account by its external id; rows that depend on earlier rows", async () => {
    const mapping = { columns: { Email: "email", Last: "last_name", Org: "account_external_id" }, defaults: { lawful_basis: "contract" }, source: "legacy" };
    await fails(run(REP, "import.preview", { object: "contact", file_name: "c.csv", content: "Email,Last\nx@y.test,X\n", mapping: { columns: { Email: "email", Last: "last_name" } } }), "validation_failed");
    const file = "Email,Last,Org\nana@acme.example,García,A1\nANA@acme.example,Garcia,\nbob@nowhere.example,Bob,ZZ\n";
    const preview = await previewed(REP, "contact", file, mapping);
    // Row 2 repeats row 1's email: the preview sees row 1's create (same transaction), so it is a skip, not a second create.
    expect(preview.report.map((e) => e.action)).toEqual(["create", "skip", "error"]);
    expect(await count("contacts")).toBe(0);
    await fails(run(REP,"import.run",{object:"contact",preview_id:preview.id,acknowledge:true}),"forbidden");
    const approved=await result<{id:string}>(OWNER,"import.save_mapping",{object:"contact",name:"Approved contact fields",...mapping,acknowledge:true});
    const p=await result<{id:string}>(REP,"import.preview",{object:"contact",file_name:"approved.csv",content:file,mapping_id:approved.id});
    await processImportJobs(system,app,registry);
    const job = await ran(REP, "contact", p.id);
    expect(job.counts).toEqual({ create: 1, update: 0, skip: 1, error: 1 });
    const ana = (await su.query("select c.lawful_basis, a.external_id from contacts c join accounts a on a.id = c.account_id where c.email = 'ana@acme.example'")).rows[0];
    expect(ana).toEqual({ lawful_basis: "contract", external_id: "A1" });
  });

  it("is for signed-in people with create rights only", async () => {
    const input = { object: "account", file_name: "f.csv", content: accounts(["B1;Beta;;;"]), mapping: accountMap };
    await fails(run(VIEWER, "import.preview", input), "forbidden");
    await fails(run({ ...(await actor(REP)), actorType: "agent" } as ActorContext, "import.preview", input), "forbidden");
    await fails(run({ ...(await actor(REP)), limit: ["account:read:all"] } as unknown as ActorContext, "import.preview", input), "forbidden");
    // Someone else's import is not found.
    const p = await result<{ id: string }>(REP, "import.preview", input);
    await fails(run(OWNER, "import.status", { object: "account", id: p.id }), "not_found");
    await processImportJobs(system, app, registry);
  });

  it("refuses broken files and mappings; discard clears the file", async () => {
    const base = { object: "account", file_name: "f.csv", mapping: accountMap };
    await fails(run(REP, "import.preview", { ...base, content: "" }), "validation_failed");
    await fails(run(REP, "import.preview", { ...base, content: "Company\nAcme\n" }), "validation_failed"); // mapped columns missing
    await fails(run(REP, "import.preview", { ...base, content: "Company\nAcme\n", mapping: { columns: { Company: "nope" } } }), "validation_failed");
    const p = await result<{ id: string }>(REP, "import.preview", { ...base, content: accounts(["C1;Gamma;;;"]) });
    await fails(run(REP, "import.discard", { object: "account", id: p.id }), "conflict"); // still queued
    await processImportJobs(system, app, registry);
    await result(REP, "import.discard", { object: "account", id: p.id });
    expect((await result<Job>(REP, "import.status", { object: "account", id: p.id })).has_file).toBe(false);
    await fails(run(REP, "import.run", { object: "account", preview_id: p.id }), "conflict");
    // The audit log keeps the file's fingerprint, never its rows.
    const audit = (await su.query("select data::text from audit_log where command='import.preview'")).rows.map((r) => r.data as string);
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.join()).toContain("sha256");
    expect(audit.join()).not.toContain("f.csv");
    expect(audit.join()).not.toContain("Gamma");
  });

  it("saves mappings per object; only their author changes them", async () => {
    const saved = await result<{ id: string; version: number }>(REP, "import.save_mapping", { object: "account", name: "Legacy", ...accountMap });
    expect((await result<{ id: string; version: number }>(REP, "import.save_mapping", { object: "account", name: "Legacy", ...accountMap })).version).toBe(2);
    await fails(run(OWNER, "import.save_mapping", { object: "account", name: "Legacy", ...accountMap }), "forbidden");
    const p = await result<{ id: string }>(OWNER, "import.preview", { object: "account", file_name: "f.csv", content: accounts(["D1;Delta;;;"]), mapping_id: saved.id });
    await processImportJobs(system, app, registry);
    expect((await result<Job>(OWNER, "import.status", { object: "account", id: p.id })).counts).toMatchObject({ create: 1 });
  });
});

describe("mapping review and recovery (W3)",()=>{
  it("counts empty cells, conversion failures and every repeated external id without logging values",async()=>{
    const mapping={columns:{Key:"external_id",Name:"name",Country:"country",Extra:""}};
    const content="Key,Name,Country,Extra\nAI,Quartz,DE,drop\nAI,,bad,ignore\n,Feldspar,,extra\n";
    const p=await previewed(OWNER,"account",content,mapping);
    const resultSet=await result<{review:{duplicates:number[];missing:number[];columns:unknown[];extra:number}}>(OWNER,
      "import.status",{id:p.id,object:"account"});
    expect(resultSet.review).toMatchObject({duplicates:[1,2],missing:[3],extra:1});
    expect(resultSet.review.columns).toContainEqual(expect.objectContaining({target:"country",empty:1,invalid:1,invalidRows:[2]}));
    expect(JSON.stringify(resultSet.review)).not.toContain("Feldspar");
    await fails(run(OWNER,"import.run",{object:"account",preview_id:p.id}),"conflict");
    const bad=await result<{issues:string[]}>(OWNER,"import.check",{object:"account",mapping:{columns:{a:"name",b:"name",c:"missing"}}});
    expect(bad.issues.length).toBeGreaterThanOrEqual(2);
  });
  it("invalidates both a changed saved version and a field access change before the first write",async()=>{
    const mapping={object:"account",name:"Changed before start",...accountMap};
    const saved=await result<{id:string}>(OWNER,"import.save_mapping",mapping);
    const p=await result<{id:string}>(OWNER,"import.preview",{object:"account",file_name:"sample.csv",
      content:accounts(["Changed-1;Only a preview;;;"]),mapping_id:saved.id});
    await processImportJobs(system,app,registry);
    await result(OWNER,"import.save_mapping",mapping);
    await fails(run(OWNER,"import.run",{object:"account",preview_id:p.id}),"conflict");
    const previous=await previewed(REP,"account",accounts(["Changed-2;Only a preview;;;"]),accountMap);
    const other={...await actor(REP),fieldRules:new Map([["account.name","read" as const]])};
    await fails(run(other,"import.run",{object:"account",preview_id:previous.id}),"conflict");
    expect((await su.query("select id from accounts where external_id like 'Changed-%'")).rows).toHaveLength(0);
  });
  it("rejects conversion options on incompatible fields and a missing lookup policy target",async()=>{
    const check=async(columns:Record<string,string>,transforms:object={})=>result<{issues:string[]}>(OWNER,"import.check",{
      object:"contact",mapping:{columns,transforms,defaults:{lawful_basis:"contract"}}});
    expect((await check({Person:"last_name"},{last_name:{format:"dmy"}})).issues.join()).toMatch(/date format/i);
    expect((await check({Person:"last_name",Team:"account_external_id",Org:"account_id"})).issues.join()).toMatch(/only once/i);
    expect((await check({Person:"last_name",Bad:"mailing_address.unknown"})).issues.join()).toMatch(/not a field/);
  });
  it("recovers a stopped worker from the last committed checkpoint without a second create",async()=>{
    const p=await previewed(OWNER,"account",accounts(["Resume-1;Checkpoint One;;;","Resume-2;Checkpoint Two;;;"]),accountMap);
    const job=await result<{id:string}>(OWNER,"import.run",{object:"account",preview_id:p.id});
    // A test-only fault in the checkpoint rolls back the second batch exactly as a disconnect would.
    await su.query(`create function deny_checkpoint() returns trigger language plpgsql as $$
      begin if new.next_row=2 and old.next_row=1 then raise exception 'test fault'; end if; return new; end $$;
      create trigger test_interruption before update of next_row on import_jobs for each row execute function deny_checkpoint()`);
    try{
      await expect(processImportJobs(system,app,registry,{batchRows:1})).rejects.toThrow("test fault");
      expect((await su.query("select next_row,status from import_jobs where id=$1",[job.id])).rows[0]).toEqual({next_row:1,status:"running"});
      expect((await su.query("select id from accounts where external_id like 'Resume-%'")).rowCount).toBe(1);
    }finally{await su.query("drop trigger test_interruption on import_jobs; drop function deny_checkpoint()");}
    await Promise.all([processImportJobs(system,app,registry),processImportJobs(system,app,registry)]);
    const done=await result<Job>(OWNER,"import.status",{object:"account",id:job.id});
    expect(done).toMatchObject({status:"done",counts:{create:2,skip:0}});
    expect(done.report.map(r=>r.row)).toEqual([1,2]);
    expect((await su.query("select id from accounts where external_id like 'Resume-%'")).rowCount).toBe(2);
  });
});

it("applies explicit date and multi-select conversions and detects option drift at run time",async()=>{
  const vals=["one","two"].map(value=>({value,label:{en:value}}));
  await result(OWNER,"field.create",{object:"account",api_name:"joining",label:{en:"Joining"},type:"date"});
  const list=await result<{id:string;version:number}>(OWNER,"field.create",{object:"account",api_name:"facilities",label:{en:"Facilities"},
    type:"multi_picklist",options:{values:vals}});
  const mapping={source:"options",columns:{Name:"name",Joined:"custom.joining",Tags:"custom.facilities"},
    transforms:{"custom.joining":{format:"dmy"},"custom.facilities":{separator:",",choices:{A:"one",B:"two"}}}};
  const input="Name;Joined;Tags\nSeason Club;23/07/2026;A,B\n";
  const bad=await result<{issues:string[];columns:{target:string;unmapped:string[]}[]}>(OWNER,"import.check",{object:"account",
    content:input.replace("A,B","A,C"),mapping});
  expect(bad.issues.length).toBeGreaterThan(0);
  expect(bad.columns.find(c=>c.target==="custom.facilities")?.unmapped).toEqual(["C"]);
  const p=await previewed(OWNER,"account",input,mapping);
  expect(p.counts.create).toBe(1);
  const started=await result<{id:string}>(OWNER,"import.run",{object:"account",preview_id:p.id});
  await result(OWNER,"field.update",{id:list.id,version:list.version,options:{values:[vals[0]]}});
  await processImportJobs(system,app,registry);
  expect(await result(OWNER,"import.status",{id:started.id,object:"account"})).toMatchObject({status:"failed",error:"mapping_out_of_date"});
  expect((await su.query("select id from accounts where name='Season Club'")).rows).toHaveLength(0);
});
