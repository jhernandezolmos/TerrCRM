import type { ActorContext, CommandOutcome, CommandServices } from "@terr/core";
import { createTenant, grantPlatformAdmin, loadActor, migrate, withActor, runCommand } from "@terr/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { domainRegistry } from "../src/index.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for RLS tests (see packages/db/test/rls.int.test.ts)");

const dbName = `terr_pages_${Date.now()}`;
const id = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
const OWNER = id(0xa1);
const OUTSIDER = id(0xa9); // has an account, member of another tenant
let admin: pg.Client;
let su: pg.Pool;
let app: pg.Pool;
let system: pg.Pool;
let tenant: string;
let otherTenant: string;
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
  await su.query(
    "insert into users (id, email, display_name) values ($1, 'owner@x.test', 'Owner'), ($2, 'outsider@x.test', 'Outsider')",
    [OWNER, OUTSIDER],
  );
  app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  app.on("error", ignoreTeardownKill);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  await grantPlatformAdmin(system, null, OWNER);
  tenant = await createTenant(system, OWNER, { name: "Club", ownerUserId: OWNER });
  otherTenant = await createTenant(system, OWNER, { name: "Other", ownerUserId: OUTSIDER });
});

afterAll(async () => {
  await app?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

type Saved = { id: string; number: number; version: number; sha256: string };
let owner: ActorContext;
let rep: ActorContext;
let observer: ActorContext;
const draft = (slug: string, options: Record<string, unknown> = {}) => ({
  slug,
  kind: "page",
  title: "Book",
  html: "<h2>Fixture marker P17</h2>",
  manifest: { kind: "page", reads: ["account.list"] },
  ...options,
});
const publish = (s: Saved) =>
  result<{ version: number }>(owner, "page.publish", {
    id: s.id,
    version: s.version,
    number: s.number,
    sha256: s.sha256,
    reviewed: true,
  });
const share = (s: Saved, a: ActorContext) =>
  result(owner, "page.share", { recordId: s.id, granteeType: "user", granteeId: a.userId, access: "read" });
const frame = async (by: ActorContext, s: Saved, extra: Record<string, unknown> = {}) => {
  const { token } = await result(by, "page.prepare", { id: s.id, ...extra });
  return result<{ handle: string; context: Record<string, unknown>; viewer: Record<string, unknown> }>(by, "page.render", {
    token,
  });
};
beforeAll(async () => {
  owner = await actor(OWNER);
  const invite = async (role: string) => {
    const member = await result(owner, "member.invite", { email: role + "@example.org", display_name: role, role });
    return actor(String(member.user_id));
  };
  rep = await invite("sales_rep");
  observer = await invite("read_only");
});
describe("Terr Pages with live Postgres and forced RLS", () => {
  it("keeps drafts private, requires the reviewed digest and restores the exact earlier version", async () => {
    const s = await result<Saved>(owner, "page.create_draft", draft("first"));
    expect((await result(owner, "page.get", { id: s.id })).sha256).toBe(s.sha256);
    await fails(result(rep, "page.get", { id: s.id }), "not_found");
    await fails(result(owner, "page.prepare", { id: s.id }), "not_found");
    await fails(publish({ ...s, sha256: "0".repeat(64) }), "conflict");
    const { version } = await publish(s);
    await fails(result(observer, "page.get", { id: s.id }), "not_found");
    await share(s, observer);
    const v2 = await result<Saved>(owner, "page.update_draft", { id: s.id, version, html: "<p>Newer</p>" });
    expect((await result(observer, "page.get", { id: s.id })).sha256).toBe(s.sha256);
    await fails(result(observer, "page.get", { id: s.id, number: 2 }), "not_found");
    await fails(result(owner, "page.update_draft", { id: s.id, version, html: "<p>stale</p>" }), "conflict");
    const { handle } = await frame(observer, s);
    const newLive = await publish(v2);
    await fails(result(observer, "page.query", { handle, command: "account.list", input: {} }), "conflict");
    const rolled = await result(owner, "page.rollback", {
      id: s.id,
      version: newLive.version,
      number: 1,
      sha256: s.sha256,
      reviewed: true,
    });
    expect(rolled.sha256).toBe(s.sha256);
    expect((await result(observer, "page.get", { slug: "first" })).sha256).toBe(s.sha256);
    const disabled = await result(owner, "page.disable", { id: s.id, version: rolled.version });
    await fails(result(observer, "page.get", { id: s.id }), "not_found");
    await result(owner, "page.delete", { id: s.id, version: disabled.version });
    await fails(result(owner, "page.get", { id: s.id }), "not_found");
    expect(
      await withActor(app, owner, async (db) => (await db.query("select id from page_versions where page_id=$1", [s.id])).rows),
    ).toEqual([]);
  });
  it("expires unused tickets after 60 seconds and isolates tenants even with owner permissions", async () => {
    const s = await result<Saved>(owner, "page.create_draft", draft("expiry"));
    await publish(s);
    const outsider = await loadActor(app, { tenantId: otherTenant, userId: OUTSIDER });
    if (!outsider) throw new Error("Missing test user");
    await fails(result(outsider, "page.get", { id: s.id }), "not_found");
    const { token } = await result(owner, "page.prepare", { id: s.id });
    await fails(result(outsider, "page.render", { token }), "forbidden");
    const later = Date.now() + 60001;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await fails(result(owner, "page.render", { token }), "forbidden");
    } finally {
      clock.mockRestore();
    }
  });
  it("keeps the active version during retention and counts other users’ private items in the quota", async () => {
    const s = await result<Saved>(owner, "page.create_draft", draft("retention"));
    let { version } = await publish(s);
    for (let n = 2; n <= 52; n++) {
      const updated = await result<Saved>(owner, "page.update_draft", { id: s.id, version, html: `<p>${n}</p>` });
      version = updated.version;
    }
    const current = await result(owner, "page.get", { id: s.id });
    expect(current.history).toHaveLength(50);
    expect((await result(owner, "page.get", { id: s.id, published: true })).sha256).toBe(s.sha256);
    await fails(result(owner, "page.get", { id: s.id, number: 2 }), "not_found");
    await su.query("insert into tenant_limits(tenant_id,name,value,set_by) values ($1,'pages',1,$2)", [tenant, OWNER]);
    try {
      await fails(result(rep, "page.create_draft", draft("overflow")), "validation_failed");
    } finally {
      await su.query("delete from tenant_limits where tenant_id=$1 and name='pages'", [tenant]);
    }
  });
  it("binds a one-use ticket to the viewer and blocks undeclared commands, preview writes and revoked access", async () => {
    const s = await result<Saved>(
      rep,
      "page.create_draft",
      draft("private", { manifest: { kind: "page", reads: ["account.list"], writes: ["account.create"] } }),
    );
    await fails(result(rep, "page.publish", { id: s.id, version: 1, number: 1, sha256: s.sha256, reviewed: true }), "forbidden");
    const pv = await frame(rep, s, { preview: true });
    const write = { command: "account.create", input: { name: "Should stay empty" }, summary: "Add one", confirmed: true };
    await fails(result(rep, "page.run", { ...write, handle: pv.handle }), "forbidden");
    await publish(s);
    await share(s, observer);
    const { token } = await result(observer, "page.prepare", { id: s.id });
    await fails(result(rep, "page.render", { token }), "forbidden");
    const { handle, viewer } = await result(observer, "page.render", { token });
    expect(Object.keys(viewer as object).sort()).toEqual(["displayName", "locale", "timezone"]);
    await fails(result(observer, "page.render", { token }), "forbidden");
    await fails(result(rep, "page.query", { handle, command: "account.list", input: {} }), "forbidden");
    await fails(result(observer, "page.query", { handle, command: "contact.list", input: {} }), "forbidden");
    await fails(result(observer, "page.run", { ...write, handle }), "forbidden");
    await result(owner, "page.unshare", { recordId: s.id, granteeType: "user", granteeId: observer.userId });
    await fails(result(observer, "page.query", { handle, command: "account.list", input: {} }), "not_found");
  });
  it("filters rows and restricted fields for each viewer and follows the tenant write policy", async () => {
    await result(owner, "field.create", {
      object: "account",
      api_name: "secret_rating",
      type: "text",
      label: { en: "Rating" },
      sensitivity: "restricted",
    });
    const acc = await result(owner, "account.create", { name: "Private account", custom: { secret_rating: "never-shown" } });
    const s = await result<Saved>(
      owner,
      "page.create_draft",
      draft("live", { manifest: { kind: "page", reads: ["account.list"], writes: ["account.update"] } }),
    );
    await publish(s);
    await share(s, rep);
    const query = async (a: ActorContext) => {
      const { handle } = await frame(a, s);
      return result<{ items: { id: string }[] }>(a, "page.query", { handle, command: "account.list", input: {} });
    };
    expect((await query(rep)).items.map((x) => x.id)).not.toContain(acc.id);
    const shown = await query(owner);
    expect(shown.items.map((x) => x.id)).toContain(acc.id);
    expect(JSON.stringify(shown)).not.toContain("never-shown");
    const { handle } = await frame(owner, s);
    const write = {
      handle,
      command: "account.update",
      input: { id: acc.id, version: acc.version, name: "Changed with approval" },
      summary: "Change the name",
      confirmed: true,
    };
    await su.query("insert into command_policies(tenant_id,command) values($1,'account.update')", [tenant]);
    try {
      const proposed = await result(owner, "page.run", write);
      expect(proposed.status).toBe("pending_approval");
      expect((await result(owner, "account.get", { id: acc.id })).name).toBe("Private account");
      expect((await result(owner, "proposal.approve", { id: proposed.proposalId })).status).toBe("executed");
    } finally {
      await su.query("delete from command_policies where tenant_id=$1", [tenant]);
    }
  });
});

describe("Placements and scoped data", () => {
  it("binds a sidebar widget to the current record, rechecks its sharing and drops the data on erasure", async () => {
    const rec = await result(owner, "contact.create", { first_name: "One", last_name: "Fixture" });
    const other = await result(owner, "contact.create", { last_name: "Second" });
    const s = await result<Saved>(
      owner,
      "page.create_draft",
      draft("side", {
        kind: "widget",
        manifest: {
          kind: "widget",
          slots: ["record.sidebar"],
          objects: ["contact"],
          reads: ["contact.get", "contact.list"],
          writes: ["contact.update", "activity.create"],
          storage: { record: true },
        },
      }),
    );
    const { version } = await publish(s);
    await share(s, rep);
    const target = { id: s.id, version, slot: "record.sidebar", object: "contact" };
    await fails(result(owner, "page.place", { ...target, slot: "record.header" }), "validation_failed");
    await fails(result(owner, "page.place", { ...target, object: "deal" }), "validation_failed");
    const placement = await result(owner, "page.place", target);
    const select = { record_id: rec.id, placement_id: placement.id };
    await fails(frame(rep, s, select), "not_found");
    const shareArgs = { recordId: rec.id, granteeType: "user", granteeId: rep.userId };
    await result(owner, "contact.share", { ...shareArgs, access: "read" });
    expect(
      (await result(rep, "page.placements", { slot: "record.sidebar", object: "contact", record_id: rec.id })).items,
    ).toHaveLength(1);
    const { handle, context } = await frame(owner, s, select);
    expect(context.recordId).toBe(rec.id);
    const get = { handle, command: "contact.get", input: { id: rec.id } };
    expect((await result(owner, "page.query", get)).id).toBe(rec.id);
    await fails(result(owner, "page.query", { ...get, input: { id: other.id } }), "forbidden");
    await fails(result(owner, "page.query", { handle, command: "contact.list", input: {} }), "forbidden");
    await fails(
      result(owner, "page.run", {
        handle,
        command: "activity.create",
        input: { type: "call", subject: "x", links: [{ object_type: "contact", record_id: other.id }] },
        summary: "Add",
        confirmed: true,
      }),
      "forbidden",
    );
    const key = { handle, scope: "record", key: "check" };
    const write = { ...key, value: { done: "stored-marker" }, confirmed: true, version: 0 };
    await result(owner, "page.storage_set", write);
    const r = await frame(rep, s, select);
    expect(await result(rep, "page.storage_get", { ...key, handle: r.handle })).toMatchObject({ value: write.value, version: 1 });
    await fails(result(rep, "page.storage_set", { ...write, handle: r.handle, version: 1 }), "forbidden");
    const diff = await frame(owner, s, { ...select, record_id: other.id });
    expect(await result(owner, "page.storage_get", { ...key, handle: diff.handle })).toBeNull();
    await result(owner, "contact.unshare", shareArgs);
    await fails(result(rep, "page.storage_get", { ...key, handle: r.handle }), "not_found");
    const dsr = await result<{ sections: { page_data: unknown[] } }>(owner, "dsr.export", { contact_id: rec.id });
    expect(dsr.sections.page_data).toHaveLength(1);
    await result(owner, "dsr.erase", { contact_id: rec.id, confirm: true });
    expect((await su.query("select id from page_data where record_id=$1", [rec.id])).rows).toHaveLength(0);
    await result(owner, "page.unplace", { id: s.id, version, placement_id: placement.id });
    await fails(result(owner, "page.storage_get", { ...key, handle: diff.handle }), "not_found");
  });
  it("organizes accessible items privately and drops inaccessible references on read and export", async () => {
    const a = await result<Saved>(owner, "page.create_draft", draft("file-a"));
    const b = await result<Saved>(owner, "page.create_draft", draft("file-b"));
    type Library = { version: number; favorites: string[]; folders: { id: string; name: string; items: string[] }[] };
    const change = (version: number, change: object) => result<Library>(observer, "page.organize", { version, change });
    const favorite = { kind: "favorite", id: a.id, on: true };
    const create = { kind: "create_folder", name: "Library marker X23" };
    await fails(change(0, favorite), "not_found");
    await publish(a);
    await publish(b);
    await share(a, observer);
    await share(b, observer);
    const first = await change(0, { ...create, items: [a.id, a.id, b.id] });
    const folder = first.folders[0]!.id;
    expect(first.folders).toEqual([{ id: folder, name: create.name, items: [a.id, b.id] }]);
    expect(await result(owner, "page.library", {})).toMatchObject({ folders: [], favorites: [] });
    await fails(change(0, favorite), "conflict");
    await fails(change(1, { ...create, name: "  library   marker x23 " }), "validation_failed");
    await fails(change(1, { kind: "move", folder: id(77), items: [a.id] }), "validation_failed");
    await fails(change(1, { kind: "create_folder", name: "   " }), "validation_failed");
    await fails(change(1, { kind: "move", folder, items: [a.id, id(78)] }), "not_found");
    expect(await change(1, favorite)).toMatchObject({ version: 2, favorites: [a.id] });
    const moved = await change(2, { kind: "create_folder", name: "Other", items: [a.id] });
    const second = moved.folders[1]!.id;
    expect(moved.folders.map(f => f.items)).toEqual([[b.id], [a.id]]);
    expect((await change(3, { kind: "rename_folder", folder: second, name: "Renamed" })).folders[1]!.name).toBe("Renamed");
    expect((await change(4, { kind: "remove_folder", folder: second })).favorites).toEqual([a.id]);
    expect((await result(observer, "page.get", { id: a.id })).id).toBe(a.id);
    await change(5, { kind: "move", folder, items: [a.id] });
    await change(6, { kind: "move", folder: null, items: [b.id] });
    const before = await result(observer, "page.library", {});
    expect(before).toMatchObject({ version: 7, favorites: [a.id], folders: [{ items: [a.id] }] });
    expect((await result(observer, "page.personal_export", {})).library).toEqual(before);
    await result(owner, "page.unshare", { recordId: a.id, granteeType: "user", granteeId: observer.userId });
    const hidden = { favorites: [], folders: [{ id: folder, name: create.name, items: [] }] };
    expect(await result(observer, "page.library", {})).toMatchObject(hidden);
    expect((await result(observer, "page.personal_export", {})).library).toMatchObject(hidden);
    const locked = { ...observer, permissions: new Set<never>() };
    await fails(result(locked, "page.library", {}), "forbidden");
    await fails(result(locked, "page.organize", { version: 7, change: create }), "forbidden");
    await result(locked, "page.personal_erase", { confirm: true });
    expect(await result(observer, "page.library", {})).toEqual({ version: 8, favorites: [], folders: [] });
    await fails(change(7, create), "conflict");
    const log = (await su.query("select data from audit_log where command in ('page.organize','page.personal_export')")).rows;
    const out = (await su.query("select payload from outbox where type='page.library_updated'")).rows;
    expect(out.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify([...log, ...out])).not.toContain(create.name);
    expect(JSON.stringify([...log, ...out])).not.toContain(a.id);
  });

  it("forces library isolation for other members, tenants and agents even in SQL", async () => {
    const change = { kind: "create_folder", name: "Only mine" };
    const input = { version: 0, change };
    const saved = await result(rep, "page.organize", input);
    expect(saved.version).toBe(1);
    const other = (await loadActor(app, { tenantId: otherTenant, userId: OUTSIDER }))!;
    const agent: ActorContext = { ...rep, actorType: "oauth_client", clientId: "fixture", limit: rep.permissions };
    const query = "select id from page_libraries where id=$1";
    expect((await app.query(query, [rep.userId])).rows).toEqual([]);
    for (const by of [owner, other, agent]) {
      await withActor(app, by, async db => {
        expect((await db.query(query, [rep.userId])).rows).toEqual([]);
        expect((await db.query("update page_libraries set version=99 where id=$1 returning id", [rep.userId])).rows).toEqual([]);
      });
    }
    await fails(result(agent, "page.library", {}), "forbidden");
    await fails(result(agent, "page.organize", input), "forbidden");
    await fails(result({ ...rep, limit: rep.permissions }, "page.organize", input), "forbidden");
    const insert = (workspace: string, user: string) => withActor(app, rep, db =>
      db.query("insert into page_libraries(tenant_id,id,settings) values($1,$2,'{}')", [workspace, user]));
    await fails(insert(otherTenant, OUTSIDER), "42501");
    await fails(insert(tenant, OWNER), "42501");
    await fails(withActor(app, rep, db => db.query("delete from page_libraries")), "42501");
    expect(await result(rep, "page.library", {})).toEqual(saved);
    const both = await Promise.allSettled(["Desk", "Inbox"].map(name =>
      result(rep, "page.organize", { version: 1, change: { ...change, name } })));
    expect(both.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(both.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "conflict" } });
  });

  it("isolates personal storage, prevents lost updates, limits size and audits metadata only", async () => {
    const s = await result<Saved>(
      owner,
      "page.create_draft",
      draft("saved", { manifest: { kind: "page", storage: { user: true, page: true } } }),
    );
    await publish(s);
    await share(s, rep);
    const { handle } = await frame(owner, s);
    const { handle: second } = await frame(rep, s);
    const key = { handle, key: "prefs", scope: "user" };
    const write = { ...key, value: "stored-marker", confirmed: true, version: 0 };
    await fails(result(owner, "page.storage_set", { ...write, value: "V".repeat(65537) }), "validation_failed");
    await result(owner, "page.storage_set", write);
    await fails(result(owner, "page.storage_set", write), "conflict");
    expect(await result(owner, "page.storage_set", { ...write, version: 1 })).toMatchObject({ version: 2 });
    await fails(result(owner, "page.storage_set", { ...write, version: 1 }), "conflict");
    expect(await result(rep, "page.storage_get", { ...key, handle: second })).toBeNull();
    await result(owner, "page.storage_set", { ...write, scope: "page" });
    expect(await result(rep, "page.storage_get", { ...key, scope: "page", handle: second })).toMatchObject({
      value: "stored-marker",
    });
    expect((await result(owner, "page.personal_export", {})).items).toHaveLength(1);
    await result(owner, "page.personal_erase", { confirm: true });
    expect((await result(owner, "page.personal_export", {})).items).toHaveLength(0);
    expect((await result(owner, "page.shared_data", { id: s.id })).items).toHaveLength(1);
    await result(owner, "page.clear_shared", { id: s.id, confirm: true });
    expect(await result(owner, "page.storage_get", { ...key, scope: "page" })).toBeNull();
    const log = (await su.query("select command,data from audit_log where command like 'page.%'")).rows;
    const out = (await su.query("select payload from outbox where type like 'page.%'")).rows;
    expect(log.map((x) => x.command)).toEqual(expect.arrayContaining(["page.create_draft", "page.publish", "page.storage_set"]));
    const logged = JSON.stringify([log, out]);
    for (const secret of ["stored-marker", "Fixture marker P17", handle]) expect(logged).not.toContain(secret);
  });
  it("lets a business user submit an app, and only an approver publish, send back, open to everyone or block it (D49)", async () => {
    const app1 = draft("rep-app", { kind: "app", manifest: { kind: "app", reads: ["account.list"] } });
    const s = await result<Saved>(rep, "page.create_draft", app1);
    const get = (by: ActorContext) => result<Record<string, unknown> & { version: number }>(by, "page.get", { id: s.id });
    await fails(result(rep, "page.publish", { id: s.id, version: 1, number: 1, sha256: s.sha256, reviewed: true }), "forbidden");
    await fails(result(rep, "page.send_back", { id: s.id, version: 1, note: "x" }), "forbidden");
    await fails(result(rep, "page.set_audience", { id: s.id, version: 1, audience: "everyone" }), "forbidden");
    await fails(result(observer, "page.submit", { id: s.id, version: 1, number: 1 }), "forbidden");
    // The database refuses too, without the command layer.
    for (const set of ["status='published',live=1,released='{1}'", "audience='everyone'", "review_note='x'"])
      await expect(withActor(app, rep, (db) => db.query(`update pages set ${set} where id=$1`, [s.id])), set).rejects.toMatchObject({ code: "42501" });
    await result(rep, "page.submit", { id: s.id, version: 1, number: 1 });
    const waiting = (await result<{ items: Record<string, unknown>[] }>(owner, "page.list", {})).items.find((x) => x.id === s.id);
    expect(waiting).toMatchObject({ submitted: 1, owner_name: "sales_rep", mine: false, kind: "app" });
    await fails(result(observer, "page.get", { id: s.id }), "not_found");
    await result(owner, "page.send_back", { id: s.id, version: 2, note: "Add a title" });
    expect(await get(rep)).toMatchObject({ submitted: null, review_note: "Add a title" });
    const v2 = await result<Saved>(rep, "page.update_draft", { id: s.id, version: 3, html: "<h1>Titled</h1>" });
    await fails(result(rep, "page.submit", { id: s.id, version: v2.version, number: 1 }), "conflict");
    await result(rep, "page.submit", { id: s.id, version: v2.version, number: 2 });
    expect(await get(owner)).toMatchObject({ submitted: 2, review_note: null });
    // An edit after submitting takes it out of the queue, so nobody approves something they did not see.
    const v3 = await result<Saved>(rep, "page.update_draft", { id: s.id, version: v2.version + 1, html: "<h1>Changed</h1>" });
    expect(await get(owner)).toMatchObject({ submitted: null });
    const { version } = await publish(v3);
    await fails(result(observer, "page.get", { id: s.id }), "not_found");
    await result(owner, "page.set_audience", { id: s.id, version, audience: "everyone" });
    expect(await get(observer)).toMatchObject({ status: "published", review_note: null, version: null });
    expect((await frame(observer, s)).context).toEqual({ kind: "app" });
    const outsider = (await loadActor(app, { tenantId: otherTenant, userId: OUTSIDER }))!;
    await fails(result(outsider, "page.get", { id: s.id }), "not_found");
    await result(owner, "page.disable", { id: s.id, version: version + 1 });
    await fails(result(observer, "page.get", { id: s.id }), "not_found");
    const external: ActorContext = { ...rep, actorType: "oauth_client", clientId: "fixture", directWrites: true, limit: rep.permissions };
    await fails(result(external, "page.submit", { id: s.id, version: version + 2, number: 3 }), "forbidden");
  });
  it("honours the per-viewer burst limit even with fresh frames", async () => {
    const s = await result<Saved>(owner, "page.create_draft", draft("busy"));
    await publish(s);
    const first = await frame(owner, s);
    const second = await frame(owner, s);
    const query = (handle: string) => result(owner, "page.query", { handle, command: "account.list", input: {} });
    for (let n = 0; n < 30; n++) await query(first.handle);
    await fails(query(second.handle), "rate_limited");
  });
  it("never lets limited actors publish, place or touch runtime storage, even with owner permissions", async () => {
    const external: ActorContext = {
      ...owner,
      actorType: "oauth_client",
      clientId: "fixture",
      directWrites: true,
      limit: owner.permissions,
    };
    const s = await result<Saved>(owner, "page.create_draft", draft("assist"));
    await fails(
      result(external, "page.publish", { id: s.id, sha256: s.sha256, reviewed: true, version: 1, number: 1 }),
      "forbidden",
    );
    await fails(result(external, "page.place", { id: s.id, slot: "home", version: 1 }), "forbidden");
    await fails(result(external, "page.prepare", { id: s.id, preview: true }), "forbidden");
    const out = await runCommand(app, registry, external, "page.create_draft", draft("proposed"), {
      summary: "Propose a new draft",
    });
    expect(out.status).toBe("pending_approval");
    if (out.status === "pending_approval") {
      const approved = await result(owner, "proposal.approve", { id: out.proposalId });
      expect(approved.status).toBe("executed");
      expect((await result(owner, "page.get", { slug: "proposed" })).status).toBe("draft");
    }
  });
});
