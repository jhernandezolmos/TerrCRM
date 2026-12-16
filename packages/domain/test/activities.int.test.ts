/**
 * Activities and tasks (B4, D16) on a REAL Postgres: links to several records, visibility through any linked
 * record, edits only under the item's own rules, Omy drafts, timelines, task assignees and status.
 * Same setup as packages/db/test/rls.int.test.ts (TERR_TEST_DATABASE_URL, throwaway database).
 */
import type { ActorContext, CommandOutcome } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_activities_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2); // sales_rep, team A
const REP_A2 = id(0xa3); // sales_rep, team A
const REP_B = id(0xa4); // sales_rep, team B
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
const registry = domainRegistry();
type Rec = Record<string, unknown> & { id: string; version: number };
type Page = { items: Rec[] };
const rec: Record<string, string> = {};

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId: T1, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: string | ActorContext, command: string, input: unknown, opts = {}): Promise<CommandOutcome> {
  return runCommand(app, registry, typeof by === "string" ? await actor(by) : by, command, input, opts);
}
async function result<T = Rec>(by: string | ActorContext, command: string, input: unknown): Promise<T> {
  const out = await run(by, command, input);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const fails = (p: Promise<unknown>, code: string, extra: Record<string, unknown> = {}) => expect(p).rejects.toMatchObject({ code, ...extra });
const ids = (p: Page) => p.items.map((r) => r.id);
const version = (table: string, rowId: string) => su.query(`select version from ${table} where id = $1`, [rowId]).then((r) => r.rows[0].version as number);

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
  for (const [i, u] of [OWNER, REP_A, REP_A2, REP_B].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [T1, TEAM_A, TEAM_B]);
  const members: [string, string, string[]][] = [
    [OWNER, "owner", []],
    [REP_A, "sales_rep", [TEAM_A]],
    [REP_A2, "sales_rep", [TEAM_A]],
    [REP_B, "sales_rep", [TEAM_B]],
  ];
  for (const [u, r, teams] of members) await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [T1, u, r, teams]);
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);

  rec.account = (await result(REP_A, "account.create", { name: "Acme", team_id: TEAM_A })).id;
  rec.contact = (await result(REP_A, "contact.create", { last_name: "Ana", account_id: rec.account, team_id: TEAM_A })).id;
  rec.otherAccount = (await result(REP_B, "account.create", { name: "Team B Co", team_id: TEAM_B })).id;
});

afterAll(async () => {
  await app?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("activities", () => {
  it("one call sits on the company and the person; visible through any linked record", async () => {
    const call = await result(REP_A, "activity.create", {
      type: "call",
      subject: "Intro call",
      body: "Talked budget.",
      direction: "outbound",
      duration_minutes: 20,
      links: [
        { object_type: "account", record_id: rec.account },
        { object_type: "contact", record_id: rec.contact },
      ],
    });
    rec.call = call.id;
    expect(call).toMatchObject({ type: "call", status: "done", owner_id: REP_A, version: 1 });
    expect((await result<Page>(REP_A, "activity.links", { id: call.id })).items).toHaveLength(2);
    expect(await result(REP_A2, "activity.get", { id: call.id })).toMatchObject({ subject: "Intro call" }); // team A reads the account
    await fails(run(REP_B, "activity.get", { id: call.id }), "not_found");

    // Sharing only the contact with REP_B opens the activity too, and only that link.
    await result(REP_A, "contact.share", { recordId: rec.contact, granteeType: "user", granteeId: REP_B, access: "read" });
    expect(await result(REP_B, "activity.get", { id: call.id })).toMatchObject({ subject: "Intro call" });
    expect((await result<Page>(REP_B, "activity.links", { id: call.id })).items).toEqual([{ object_type: "contact", record_id: rec.contact }]);
    await su.query("delete from record_shares");
  });

  it("seeing an activity is not editing it: only the author's owner/scope rules allow changes", async () => {
    await fails(run(REP_A2, "activity.update", { id: rec.call, version: 1, subject: "Mine now" }), "forbidden");
    expect(await result(REP_A, "activity.update", { id: rec.call, version: 1, subject: "Intro call (EN)" })).toMatchObject({ version: 2 });
    expect(await result(OWNER, "activity.update", { id: rec.call, version: 2, outcome: "follow-up" })).toMatchObject({ version: 3 });
    await fails(run(REP_A, "activity.update", { id: rec.call, version: 2, subject: "stale" }), "conflict");
  });

  it("validates type, direction, content and link targets", async () => {
    const link = [{ object_type: "account", record_id: rec.account }];
    await fails(run(REP_A, "activity.create", { type: "email_log", subject: "x", links: link }), "validation_failed"); // not an MVP type (D16)
    await fails(run(REP_A, "activity.create", { type: "note", subject: "x", direction: "inbound", links: link }), "validation_failed");
    await fails(run(REP_A, "activity.create", { type: "note", links: link }), "validation_failed"); // no subject or body
    await fails(run(REP_A, "activity.create", { type: "note", subject: "x", links: [{ object_type: "account", record_id: rec.otherAccount }] }), "validation_failed");
    await fails(run(REP_A, "activity.create", { type: "note", subject: "x", links: [{ object_type: "task", record_id: rec.account }] }), "validation_failed");
  });

  it("an unlinked note is private to its author (and read-all roles)", async () => {
    const note = await result(REP_A, "activity.create", { type: "note", body: "Just for me" });
    await fails(run(REP_A2, "activity.get", { id: note.id }), "not_found");
    expect(await result(OWNER, "activity.get", { id: note.id })).toMatchObject({ body: "Just for me" });
  });

  it("link and unlink bump the version and change who sees it", async () => {
    const note = await result(REP_A, "activity.create", { type: "note", body: "Shared later" });
    await result(REP_A, "activity.link", { id: note.id, object_type: "account", record_id: rec.account });
    expect(await version("activities", note.id)).toBe(2);
    expect(await result(REP_A2, "activity.get", { id: note.id })).toMatchObject({ body: "Shared later" });
    await fails(run(REP_A2, "activity.unlink", { id: note.id, object_type: "account", record_id: rec.account }), "forbidden");
    await result(REP_A, "activity.unlink", { id: note.id, object_type: "account", record_id: rec.account });
    await fails(run(REP_A2, "activity.get", { id: note.id }), "not_found");
  });

  it("the timeline of a record lists its visible activities, newest first", async () => {
    const at = (d: string) => ({ type: "meeting", subject: d, occurred_at: `${d}T10:00:00Z`, links: [{ object_type: "contact", record_id: rec.contact }] });
    await result(REP_A, "activity.create", at("2026-01-10"));
    await result(REP_A, "activity.create", at("2026-03-10"));
    const t = await result<Page>(REP_A2, "activity.for_record", { object_type: "contact", record_id: rec.contact });
    expect(t.items.map((r) => r.subject)).toEqual(expect.arrayContaining(["2026-03-10", "2026-01-10"]));
    const subjects = t.items.map((r) => r.subject as string);
    expect(subjects.indexOf("2026-03-10")).toBeLessThan(subjects.indexOf("2026-01-10"));
    expect((await result<Page>(REP_B, "activity.for_record", { object_type: "contact", record_id: rec.contact })).items).toEqual([]);
  });

  it("Omy drafts directly (auto) but only a person completes a draft; Omy's plain create is a proposal", async () => {
    const omy = (await loadActor(app, { tenantId: T1, userId: REP_A, actorType: "agent", agentId: "omy-drafter", agentRole: "agent_drafter" }))!;
    const draft = await result(omy, "activity.create_draft", { type: "note", subject: "Follow-up email text", body: "Hola Ana…", links: [{ object_type: "contact", record_id: rec.contact }] });
    expect(draft).toMatchObject({ status: "draft", owner_id: REP_A });
    await fails(run(omy, "activity.complete_draft", { id: draft.id, version: 1 }), "forbidden");
    expect(await result(REP_A, "activity.complete_draft", { id: draft.id, version: 1 })).toEqual({ id: draft.id, version: 2, status: "done" });
    await fails(run(REP_A, "activity.complete_draft", { id: draft.id, version: 2 }), "conflict"); // already done
    const out = await run(omy, "activity.create", { type: "note", subject: "x" }, { summary: "Log a note" });
    expect(out.status).toBe("pending_approval");
  });

  it("RLS holds with the command layer bypassed", async () => {
    const b = await actor(REP_B);
    await expect(
      withActor(app, b, (c) => c.query("insert into activity_links (tenant_id, activity_id, object_type, record_id) values ($1, $2, 'account', $3)", [T1, rec.call, rec.otherAccount])),
    ).rejects.toThrow(/row-level security/);
    const rows = await withActor(app, b, async (c) => (await c.query("select id from activities where id = $1", [rec.call])).rows);
    expect(rows).toEqual([]);
  });
});

describe("tasks", () => {
  it("the assignee sees and works the task; others in other teams do not see it", async () => {
    const t = await result(REP_A, "task.create", { subject: "Send proposal", due_date: "2027-01-15", due_time: "09:30", priority: "high", assignee_id: REP_A2 });
    expect(t).toMatchObject({ status: "open", completed_at: null, owner_id: REP_A, assignee_id: REP_A2 });
    expect(await result(REP_A2, "task.get", { id: t.id })).toMatchObject({ subject: "Send proposal" });
    await fails(run(REP_B, "task.get", { id: t.id }), "not_found");
    const done = await result(REP_A2, "task.set_status", { id: t.id, version: 1, status: "done" });
    expect(done).toMatchObject({ status: "done", version: 2 });
    expect(done.completed_at).not.toBeNull();
    expect(await result(REP_A, "task.set_status", { id: t.id, version: 2, status: "open" })).toMatchObject({ status: "open", completed_at: null });
    await fails(run(REP_B, "task.set_status", { id: t.id, version: 3, status: "done" }), "not_found");
    await fails(run(REP_A2, "task.set_status", { id: t.id, version: 1, status: "done" }), "conflict");
    // task.complete: the same rules, as a shortcut.
    const completed = await result(REP_A2, "task.complete", { id: t.id, version: 3 });
    expect(completed).toMatchObject({ status: "done", version: 4 });
    expect(completed.completed_at).not.toBeNull();
    await fails(run(REP_A2, "task.complete", { id: t.id, version: 3 }), "conflict");
    await fails(run(REP_B, "task.complete", { id: t.id, version: 4 }), "not_found");
  });

  it("notifies only the assignee once and isolates read receipts",async()=>{
    await result(REP_A,"task.create",{subject:"Personal reminder",assignee_id:REP_A2,remind_at:"2020-01-01T10:00:00Z"});
    await su.query("select app.enqueue_task_reminders()");
    await su.query("select app.enqueue_task_reminders()");
    const items = (await result<Page>(REP_A2,"task.reminders",{})).items;
    expect(items).toHaveLength(1);
    expect((await result<Page>(REP_A,"task.reminders",{})).items).toHaveLength(0);
    const input={id:items[0]!.notification_id};
    await fails(run(REP_A,"task.dismiss_reminder",input),"not_found");
    await result(REP_A2,"task.dismiss_reminder",input);
    expect((await result<Page>(REP_A2,"task.reminders",{})).items).toHaveLength(0);
  });

  it("validates the assignee, due time and status path", async () => {
    await fails(run(REP_A, "task.create", { subject: "x", assignee_id: id(0xdead) }), "validation_failed");
    await fails(run(REP_A, "task.create", { subject: "x", due_time: "10:00" }), "validation_failed");
    await fails(run(REP_A, "task.create", { subject: "x", status: "done" }), "validation_failed"); // status only via set_status
    await fails(run(REP_A, "task.create", {}), "validation_failed");
  });

  it("links to records like activities; lists by record and by assignee", async () => {
    const t = await result(REP_A, "task.create", { subject: "Call Ana back", due_date: "2027-01-02", links: [{ object_type: "contact", record_id: rec.contact }] });
    const forContact = await result<Page>(REP_A2, "task.for_record", { object_type: "contact", record_id: rec.contact });
    expect(ids(forContact)).toContain(t.id);
    const mine = await result<Page>(REP_A2, "task.list", { assignee_id: REP_A2 });
    expect(mine.items.every((r) => r.assignee_id === REP_A2)).toBe(true);
  });
});
