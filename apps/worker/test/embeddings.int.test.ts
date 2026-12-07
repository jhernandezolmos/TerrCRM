/**
 * Semantic search (B8, D25) on a REAL Postgres with the mock embedder: off until the tenant turns it on and the
 * deployment has an embedder; the worker embeds done activities only for tenants that turned it on, re-embeds changed
 * text, drops vectors of deleted activities and restricted fields; results are only activities the caller can read.
 * Needs TERR_TEST_DATABASE_URL.
 */
import type { ActorContext, CommandOutcome, CommandServices } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import { MockEmbedder } from "@terr/llm";
import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embedPending } from "../src/embeddings.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const dbName = `terr_embed_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const REP_A = id(0xa2);
const REP_B = id(0xa3);
const OTHER = id(0xa4); // owner in T2
const TEAM_A = id(0xf1);
const TEAM_B = id(0xf2);

let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
let system: pg.Pool;
const registry = domainRegistry();
const embedder = new MockEmbedder();
const services: CommandServices = { embedQuery: async (text) => ({ model: embedder.model, vector: (await embedder.embed([text]))[0]! }) };
type Rec = Record<string, unknown> & { id: string; version: number };

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};
async function actor(userId: string, tenantId = T1): Promise<ActorContext> {
  const a = await loadActor(app, { tenantId, userId });
  if (!a) throw new Error(`no actor for ${userId}`);
  return a;
}
async function run(by: string, command: string, input: unknown, withServices = true, tenantId = T1): Promise<CommandOutcome> {
  return runCommand(app, registry, await actor(by, tenantId), command, input, {}, withServices ? { services } : {});
}
async function result<T = Rec>(by: string, command: string, input: unknown, tenantId = T1): Promise<T> {
  const out = await run(by, command, input, true, tenantId);
  if (out.status !== "executed") throw new Error(`expected executed, got ${out.status}`);
  return out.result as T;
}
const subjects = async (by: string, q: string, tenantId = T1) =>
  (await result<{ items: Rec[] }>(by, "activity.semantic_search", { q, limit: 3 }, tenantId)).items.map((r) => r.subject);
const stored = async () => Number((await su.query("select count(*)::int as n from embeddings")).rows[0].n);

let account: Rec;
const note = (by: string, subject: string, body: string, extra: Record<string, unknown> = {}, tenantId = T1, acc = account) =>
  result(by, "activity.create", { type: "note", subject, body, links: [{ object_type: "account", record_id: acc.id }], ...extra }, tenantId);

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
  await su.query(`insert into tenants (id, name) values ($1, 'one'), ($2, 'two')`, [T1, T2]);
  await seedDefaultRoles(su, T1);
  await seedDefaultRoles(su, T2);
  for (const [i, u] of [OWNER, REP_A, REP_B, OTHER].entries()) {
    await su.query("insert into users (id, email, display_name) values ($1, $2, $3)", [u, `u${i}@x.test`, `U${i}`]);
  }
  await su.query(`insert into teams (tenant_id, id, api_name, label) values ($1, $2, 'team_a', '{"en":"A"}'), ($1, $3, 'team_b', '{"en":"B"}')`, [T1, TEAM_A, TEAM_B]);
  for (const [t, u, r, teams] of [
    [T1, OWNER, "owner", []],
    [T1, REP_A, "sales_rep", [TEAM_A]],
    [T1, REP_B, "sales_rep", [TEAM_B]],
    [T2, OTHER, "owner", []],
  ] as [string, string, string, string[]][]) {
    await su.query("insert into memberships (tenant_id, user_id, role, team_ids) values ($1, $2, $3, $4)", [t, u, r, teams]);
  }
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  account = await result(REP_A, "account.create", { name: "Acme", team_id: TEAM_A });
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("semantic search (B8)", () => {
  it("is off until the tenant turns it on; the worker reads nothing before", async () => {
    await note(REP_A, "Padel courts", "They want four new padel courts for the summer league");
    await note(REP_A, "Invoice question", "Billing asked about the March invoice and VAT");
    await expect(run(REP_A, "activity.semantic_search", { q: "padel" })).rejects.toMatchObject({ code: "conflict" });
    expect(await embedPending(system, embedder)).toEqual({ embedded: 0, removed: 0 });
    // Only an admin turns it on (and never an agent: `admin` is human-only).
    await expect(run(REP_A, "tenant.update_settings", { semantic_search: true })).rejects.toMatchObject({ code: "forbidden" });
    expect(await result(OWNER, "tenant.update_settings", { semantic_search: true })).toMatchObject({ semantic_search: true });
    expect(await result(OWNER, "tenant.settings", {})).toMatchObject({ semantic_search: true });
    // On, but no embedder on this deployment.
    await expect(run(REP_A, "activity.semantic_search", { q: "padel" }, false)).rejects.toMatchObject({ code: "model_unavailable" });
  });

  it("embeds done activities and finds the closest first, only among visible ones", async () => {
    await result(REP_A, "activity.create_draft", { type: "note", subject: "Draft padel", body: "padel padel", links: [{ object_type: "account", record_id: account.id }] });
    expect((await embedPending(system, embedder)).embedded).toBe(2); // the draft is not embedded
    expect(await embedPending(system, embedder)).toEqual({ embedded: 0, removed: 0 }); // nothing changed
    expect(await subjects(REP_A, "new padel courts league")).toEqual(["Padel courts", "Invoice question"]);
    expect((await subjects(REP_A, "march invoice vat"))[0]).toBe("Invoice question");
    expect(await subjects(REP_B, "padel courts")).toEqual([]); // another team's account
    const found = (await result<{ model: string; items: Rec[] }>(OWNER, "activity.semantic_search", { q: "padel" })).items[0]!;
    expect(found).toMatchObject({ subject: "Padel courts" });
    expect(typeof found.score).toBe("number");
    expect(found).not.toHaveProperty("search");
  });

  it("keeps tenants apart: another tenant's switch and vectors are its own", async () => {
    const acc = await result(OTHER, "account.create", { name: "Other" }, T2);
    await note(OTHER, "Padel too", "padel courts", {}, T2, acc);
    expect((await embedPending(system, embedder)).embedded).toBe(0); // T2 has it off
    await expect(run(OTHER, "activity.semantic_search", { q: "padel" }, true, T2)).rejects.toMatchObject({ code: "conflict" });
    await result(OTHER, "tenant.update_settings", { semantic_search: true }, T2);
    expect((await embedPending(system, embedder)).embedded).toBe(1);
    expect(await subjects(OTHER, "padel", T2)).toEqual(["Padel too"]);
    expect(await subjects(REP_A, "padel")).not.toContain("Padel too");
  });

  it("re-embeds changed text, drops deleted activities, never embeds restricted fields", async () => {
    const before = await stored();
    const n = await note(REP_A, "Catering", "Lunch for the tournament");
    await embedPending(system, embedder);
    const sha = async () => (await su.query("select content_sha256 from embeddings where record_id = $1", [n.id])).rows[0]?.content_sha256 as string | undefined;
    const first = await sha();
    const updated = await result(REP_A, "activity.update", { id: n.id, version: n.version, body: "Dinner for the tournament" });
    expect((await embedPending(system, embedder)).embedded).toBe(1);
    expect(await sha()).not.toBe(first);

    // A tenant admin marks activity bodies restricted: vectors are rebuilt from subjects only.
    const obj = (
      await su.query(
        `insert into object_definitions (tenant_id, id, api_name, label, is_custom) values ($1, gen_random_uuid(), 'activity', '{"en":"Activity"}', false)
         on conflict (tenant_id, api_name) do update set api_name = excluded.api_name returning id`,
        [T1],
      )
    ).rows[0].id;
    await su.query(
      `insert into field_definitions (tenant_id, id, object_id, api_name, label, type, sensitivity, is_custom)
       values ($1, gen_random_uuid(), $2, 'body', '{"en":"Body"}', 'long_text', 'restricted', false)`,
      [T1, obj],
    );
    expect((await embedPending(system, embedder)).embedded).toBe(3); // every T1 note
    const bodyOnly = await su.query("select count(*)::int as n from embeddings where tenant_id = $1", [T1]);
    expect(bodyOnly.rows[0].n).toBe(3);
    // What was embedded is the subject alone; reps cannot see restricted bodies, so they cannot search them either.
    expect(await sha()).toBe(createHash("sha256").update("Catering").digest("hex"));
    await expect(run(REP_A, "activity.semantic_search", { q: "dinner" })).rejects.toMatchObject({ code: "forbidden" });
    await su.query("delete from field_definitions where tenant_id = $1 and api_name = 'body'", [T1]);
    await embedPending(system, embedder);

    await result(OWNER, "activity.delete", { id: n.id, version: updated.version });
    expect((await embedPending(system, embedder)).removed).toBe(1);
    expect(await stored()).toBe(before);

    // Turning it off drops the tenant's vectors.
    await result(OWNER, "tenant.update_settings", { semantic_search: false });
    expect((await embedPending(system, embedder)).removed).toBe(2);
  });
});
