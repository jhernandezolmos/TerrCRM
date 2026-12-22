/**
 * GDPR (B9, D26) on a REAL Postgres: a data subject export holds what Terr knows about a contact and is audited
 * without its data; an erase deletes the contact and what is only theirs, unlinks what is shared, redacts the audit
 * log, events and proposals that mention them, and `audit.verify` still passes. Admins only, people only.
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_dsr_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2);
const REP_B = id(0xa3);
const MANAGER = id(0xa4);
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string; version: number };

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
async function result<T = Rec>(by: string | ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const count = async (sql: string, params: unknown[] = []) => Number((await su.query(`select count(*)::int as n from ${sql}`, params)).rows[0].n);

const r = {} as Record<"acme" | "ana" | "bob" | "onlyAna" | "anaBob" | "anaAcme" | "task" | "deal", Rec>;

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
  for (const [i, u] of [OWNER, REP_A, REP_B, MANAGER].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [T1, TEAM_A, TEAM_B]);
  for (const [u, role, teams] of [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_B]],
    [MANAGER, "sales_manager", [TEAM_A]],
  ] as [string, string, string[]][]) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, role, teams]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);

  r.acme = await result(REP_A, "account.create", { name: "Acme", team_id: TEAM_A });
  r.ana = await result(REP_A, "contact.create", { first_name: "Ana", last_name: "Ruiz", email: "ana.ruiz@acme.example", account_id: r.acme.id, lawful_basis: "contract", team_id: TEAM_A });
  r.bob = await result(REP_A, "contact.create", { first_name: "Bob", last_name: "Lee", email: "bob@acme.example", lawful_basis: "contract", team_id: TEAM_A });
  const link = (o: string, x: Rec) => ({ object_type: o, record_id: x.id });
  r.onlyAna = await result(REP_A, "activity.create", { type: "call", subject: "Call with Ana", body: "Ana's private phone is 600", links: [link("contact", r.ana)] });
  await result(REP_A, "call.save_transcript", { id: r.onlyAna.id, version: 0, transcript: "Speaker: Private transcript.", consent: true });
  r.anaBob = await result(REP_A, "activity.create", { type: "meeting", subject: "Ana and Bob", body: "Kick-off", links: [link("contact", r.ana), link("contact", r.bob)] });
  r.anaAcme = await result(REP_A, "activity.create", { type: "note", subject: "Acme note", body: "Pricing", links: [link("contact", r.ana), link("account", r.acme)] });
  r.task = await result(REP_A, "task.create", { subject: "Send Ana the contract", links: [link("contact", r.ana)] });
  const p = await result(OWNER, "pipeline.create", { api_name: "sales", label: { en: "Sales" }, is_default: true });
  await result(OWNER, "pipeline.add_stage", { pipeline_id: p.id, api_name: "lead", label: { en: "Lead" }, position: 0, probability: 10, kind: "open" });
  r.deal = await result(REP_A, "deal.create", { name: "Acme renewal", account_id: r.acme.id, team_id: TEAM_A });
  await result(REP_A, "deal.add_contact", { deal_id: r.deal.id, contact_id: r.ana.id, role: "champion" });
  await result(REP_A, "contact.share", { recordId: r.ana.id, granteeType: "user", granteeId: REP_B, access: "read" });
  // Omy proposes a change to her record (pending, with her data in the arguments and summary).
  const agent = (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;
  const proposed = await runCommand(app, registry, agent, "contact.update", { id: r.ana.id, version: r.ana.version, title: "CFO" }, { summary: "Set Ana Ruiz's title to CFO", targetId: r.ana.id });
  expect(proposed.status).toBe("pending_approval");
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("GDPR (B9)", () => {
  it("exports what Terr holds about a contact; audited with counts only, no event", async () => {
    await result(OWNER,"attachment.add",{object:"contact",record_id:r.ana.id,file_name:"portrait-note.txt",base64:Buffer.from("Synthetic").toString("base64")});
    const outbox = await count("outbox");
    const out = await result<{ format: string; sections: Record<string, Rec[]> }>(OWNER, "dsr.export", { contact_id: r.ana.id });
    expect(out.format).toBe("terr.dsr.v1");
    expect(out.sections.call_transcripts).toEqual([{ activity_id: r.onlyAna.id, transcript: "Speaker: Private transcript." }]);
    expect(out.sections.attachments).toEqual([expect.objectContaining({file_name:"portrait-note.txt",bytes:9})]);
    expect(out.sections.contact![0]).toMatchObject({ email: "ana.ruiz@acme.example", lawful_basis: "contract" });
    expect(out.sections.contact![0]).not.toHaveProperty("search");
    expect(out.sections.accounts).toEqual([expect.objectContaining({ account_name: "Acme", is_primary: true })]);
    expect(out.sections.deals).toEqual([expect.objectContaining({ deal_name: "Acme renewal", role: "champion" })]);
    expect(out.sections.activities!.map((a) => a.subject).sort()).toEqual(["Acme note", "Ana and Bob", "Call with Ana"]);
    expect(out.sections.tasks!.map((t) => t.subject)).toEqual(["Send Ana the contract"]);
    expect(out.sections.shares).toEqual([expect.objectContaining({ grantee_id: REP_B, access: "read" })]);
    expect(out.sections.processing!.length).toBeGreaterThanOrEqual(5);
    expect(out.sections.processing![0]).not.toHaveProperty("data");

    const logged = (await su.query("select data from audit_log where command = 'dsr.export'")).rows;
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0].data)).not.toContain("ana.ruiz");
    expect(JSON.stringify(logged[0].data)).not.toContain("Private transcript");
    expect(logged[0].data.result.counts).toMatchObject({ contact: 1, activities: 3, tasks: 1 });
    expect(await count("outbox")).toBe(outbox);
  });

  it("omits speech from contact exports without both field access and activity export rights", async () => {
    const owner = await actor(OWNER);
    const hidden = { ...owner, fieldRules: new Map([["activity.body", "hidden" as const]]) };
    const contactOnly: ActorContext = { ...owner, permissions: new Set(["*:read:all", "contact:export:all"]) };
    for (const by of [hidden, contactOnly]) {
      const out = await result<{ sections: Record<string, unknown[]> }>(by, "dsr.export", { contact_id: r.ana.id });
      expect(out.sections.call_transcripts).toEqual([]);
      expect(JSON.stringify(out)).not.toContain("Private transcript");
    }
  });

  it("is for admins (erase) and exporters (export), signed-in people only", async () => {
    await fails(run(REP_A, "dsr.export", { contact_id: r.ana.id }), "forbidden"); // no export permission
    expect((await result<{ sections: Record<string, unknown[]> }>(MANAGER, "dsr.export", { contact_id: r.ana.id })).sections.contact).toHaveLength(1);
    await fails(run({ ...(await actor(OWNER)), actorType: "agent" } as ActorContext, "dsr.export", { contact_id: r.ana.id }), "forbidden");
    await fails(run(MANAGER, "dsr.erase", { contact_id: r.ana.id, confirm: true }), "forbidden");
    await fails(run({ ...(await actor(OWNER)), actorType: "agent" } as ActorContext, "dsr.erase", { contact_id: r.ana.id, confirm: true }), "forbidden");
    await fails(run(OWNER, "dsr.erase", { contact_id: r.ana.id }), "validation_failed"); // no confirm
    await fails(run(OWNER, "dsr.erase", { contact_id: id(0xdead), confirm: true }), "not_found");
    await fails(run(MANAGER, "audit.verify", {}), "forbidden");
  });

  it("erases the contact and what is only theirs, unlinks what is shared, keeps the audit chain valid", async () => {
    const before = (await su.query("select count(*)::int as n from audit_log where data::text like '%ana.ruiz%' or data::text like '%private phone%'")).rows[0].n;
    expect(before).toBeGreaterThan(0);
    const out = await result<Record<string, unknown>>(OWNER, "dsr.erase", { contact_id: r.ana.id, confirm: true });
    expect(await count("record_attachments where record_id = $1",[r.ana.id])).toBe(0);
    expect(out).toMatchObject({ erased: true, activities_deleted: 1, activities_unlinked: 2, tasks_deleted: 1, tasks_unlinked: 0, audit_entries_not_redactable: 0 });
    expect(out.audit_entries_redacted as number).toBeGreaterThanOrEqual(before);

    expect(await count("contacts where id = $1", [r.ana.id])).toBe(0);
    expect(await count("activities where id = $1", [r.onlyAna.id])).toBe(0);
    expect(await count("call_sessions where id = $1", [r.onlyAna.id])).toBe(0);
    expect(await count("tasks where id = $1", [r.task.id])).toBe(0);
    expect(await count("activities where id = any($1)", [[r.anaBob.id, r.anaAcme.id]])).toBe(2);
    expect(await count("activity_links where record_id = $1", [r.ana.id])).toBe(0);
    expect(await count("activity_links where activity_id = $1", [r.anaBob.id])).toBe(1); // Bob keeps it
    expect(await count("account_contacts where contact_id = $1", [r.ana.id])).toBe(0);
    expect(await count("deal_contacts where contact_id = $1", [r.ana.id])).toBe(0);
    expect(await count("record_shares where record_id = $1", [r.ana.id])).toBe(0);
    expect(await count("contacts where id = $1", [r.bob.id])).toBe(1);

    // Nothing that mentioned her keeps her data: audit log, events, webhook deliveries.
    for (const t of ["audit_log", "outbox", "webhook_deliveries"]) {
      const col = t === "audit_log" ? "data" : "payload";
      expect(await count(`${t} where ${col}::text like '%ana.ruiz%' or ${col}::text like '%private phone%' or ${col}::text like '%${r.ana.id}%'`)).toBe(
        t === "audit_log" ? 1 : t === "outbox" ? 1 : 0, // the erase's own entry and event: her id only
      );
    }
    const own = (await su.query("select data from audit_log where command = 'dsr.erase'")).rows[0].data;
    expect(JSON.stringify(own)).not.toContain("ana.ruiz");
    expect((await su.query("select payload from outbox where type = 'contact.erased'")).rows[0].payload).toMatchObject({ contact_id: r.ana.id, erased: true });

    const proposal = (await su.query("select status, summary, arguments, snapshot from agent_proposals where target_id = $1", [r.ana.id])).rows[0];
    expect(proposal).toMatchObject({ status: "expired", summary: "redacted (data subject erased)", arguments: { redacted: true }, snapshot: { redacted: true } });
    expect(out.proposals_redacted).toBe(1);

    const verified = await result<{ ok: boolean; count: number; redacted: number }>(OWNER, "audit.verify", {});
    expect(verified).toMatchObject({ ok: true });
    expect(verified.redacted).toBe(out.audit_entries_redacted);
    await fails(run(OWNER, "dsr.export", { contact_id: r.ana.id }), "not_found");
  });
});
