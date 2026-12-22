/**
 * The command API (B7c) over HTTP on a REAL Postgres: a signed-in person runs commands in their active tenant through
 * the one command layer; answers map to HTTP statuses; CSRF origin check; no session, no tenant or a removed
 * membership = 401; the import upload is the only large body. Needs TERR_TEST_DATABASE_URL.
 */
import { AuthService, base32Decode, hotp, totpStep } from "@terr/auth";
import { decryptSecret,encryptSecret,signWebhook,uuidv7 } from "@terr/core";
import { loadActor, migrate, runCommand, seedDefaultRoles, withActor } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { meetingFixture } from "./meeting-fixture.js";
import { loadConfig } from "../src/config.js";
import { buildServer } from "../src/server.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const ORIGIN = "https://crm.example.test";
const COOKIE = "__Host-terr_session";
const PASSWORD = "tram lamp ocean 42";
const dbName = `terr_cmdapi_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";

let admin: pg.Client;
let su: pg.Pool;
let system: pg.Pool;
let appRole: pg.Pool;
let server: FastifyInstance;
let auth: AuthService;
let clock = Date.now();
let ip = 0;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown, cookie?: string, origin: string | null = ORIGIN) {
  ip++;
  return server.inject({
    method,
    url,
    ...(body === undefined ? {} : { payload: body as object }),
    remoteAddress: `198.51.100.${ip % 250}`,
    headers: { ...(origin ? { origin } : {}), ...(cookie ? { cookie: `${COOKIE}=${cookie}` } : {}) },
  });
}
const cmd = (name: string, input: unknown, cookie?: string, origin: string | null = ORIGIN) => call("POST", `/api/commands/${name}`, input, cookie, origin);

function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const m = new RegExp(`${COOKIE}=([^;]*)`).exec(String(res.headers["set-cookie"] ?? ""));
  if (!m?.[1]) throw new Error("no session cookie");
  return m[1];
}

/** Invite -> password -> authenticator -> full session with T1 active (as a member with `role`). */
async function signedIn(email: string, role: string): Promise<{ cookie: string; userId: string }> {
  const invite = await auth.createInvite(email, email);
  await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)", [T1, invite.userId, role]);
  expect((await call("POST", "/auth/invite/accept", { token: invite.token, password: PASSWORD })).statusCode).toBe(200);
  const pending = sessionCookie(await call("POST", "/auth/login", { email, password: PASSWORD }));
  const secret = (await call("POST", "/auth/totp/setup", {}, pending)).json().secret as string;
  const confirm = await call("POST", "/auth/totp/confirm", { code: hotp(base32Decode(secret), totpStep(clock)) }, pending);
  const cookie = sessionCookie(confirm);
  expect((await call("POST", "/auth/tenant", { tenantId: T1 }, cookie)).statusCode).toBe(200);
  return { cookie, userId: invite.userId };
}

let rep: { cookie: string; userId: string };
let viewer: { cookie: string; userId: string };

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
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  appRole = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  appRole.on("error", ignoreTeardownKill);
  await su.query("insert into tenants (id, name) values ($1, 'one')", [T1]);
  await seedDefaultRoles(su, T1);
  auth = new AuthService({ pool: system, authKey: randomBytes(32), now: () => clock });
  const inbound=randomBytes(32);
  server = await buildServer({ services:{sealInbound:(v,c)=>encryptSecret(inbound,v,c),openInbound:(v,c)=>decryptSecret(inbound,v,c)},config: loadConfig({ TERR_PUBLIC_URL: ORIGIN }), auth, pool: appRole, registry: domainRegistry() });
  rep = await signedIn("rep@example.test", "sales_rep");
  clock += 31_000;
  viewer = await signedIn("viewer@example.test", "read_only");
});

afterAll(async () => {
  await server?.close();
  await appRole?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

describe("command API (B7c)", () => {
  it("runs commands as the signed-in person, with versions and audit", async () => {
    const created = await cmd("account.create", { name: "Acme", website: "https://acme.example" }, rep.cookie);
    expect(created.statusCode).toBe(200);
    expect(created.headers["cache-control"]).toBe("no-store");
    const acc = created.json().result;
    expect(acc).toMatchObject({ name: "Acme", domain: "acme.example", owner_id: rep.userId, version: 1 });
    expect((await cmd("account.get", { id: acc.id }, viewer.cookie)).json().result.name).toBe("Acme");
    expect((await cmd("account.update", { id: acc.id, version: 1, industry: "Retail" }, rep.cookie)).json().result.version).toBe(2);
    const audit = (await su.query("select user_id, actor_type, command from audit_log where command = 'account.update'")).rows;
    expect(audit).toEqual([{ user_id: rep.userId, actor_type: "user", command: "account.update" }]);
  });

  it("maps errors to statuses", async () => {
    expect((await cmd("account.create", { name: "" }, rep.cookie)).statusCode).toBe(400);
    expect((await cmd("account.create", { name: "Nope" }, viewer.cookie)).statusCode).toBe(403);
    expect((await cmd("account.get", { id: "00000000-0000-7000-8000-00000000ffff" }, rep.cookie)).statusCode).toBe(404);
    expect((await cmd("no.such_command", {}, rep.cookie)).json()).toMatchObject({ error: "unknown_command" });
    const stale = await cmd("account.update", { id: (await cmd("account.list", {}, rep.cookie)).json().result.items[0].id, version: 1, industry: "X" }, rep.cookie);
    expect(stale.statusCode).toBe(409);
    const dup = await cmd("account.create", { name: "ACME" }, rep.cookie);
    expect(dup.statusCode).toBe(409);
    expect(dup.json().details.possible_duplicates).toHaveLength(1);
  });

  it("uses the same session, origin, role and version checks for resource aliases",async()=>{
    expect((await call("GET","/api/accounts")).statusCode).toBe(401);
    expect((await call("POST","/api/accounts",{name:"Denied"},rep.cookie,null)).statusCode).toBe(403);
    const created = await call("POST","/api/accounts",{name:"Alias case"},rep.cookie);
    expect(created.statusCode).toBe(200);
    const url = "/api/accounts/"+created.json().result.id;
    expect((await call("GET",url,undefined,rep.cookie,null)).json().result.name).toBe("Alias case");
    expect((await call("GET","/api/accounts?limit=1&deleted=false",undefined,rep.cookie)).json().result.items).toHaveLength(1);
    expect((await call("PATCH",url,{version:1,name:"Denied"},viewer.cookie)).statusCode).toBe(403);
    expect((await call("PATCH",url,{version:1,name:"Revised"},rep.cookie)).json().result.version).toBe(2);
    expect((await call("PATCH",url,{version:1,name:"Stale"},rep.cookie)).statusCode).toBe(409);
    expect((await call("DELETE",url,{version:2},viewer.cookie)).statusCode).toBe(403);
  });

  it("needs a session, an active tenant, a current membership and our origin", async () => {
    expect((await cmd("account.list", {})).statusCode).toBe(401);
    expect((await cmd("account.list", {}, "made-up-token")).statusCode).toBe(401);
    expect((await cmd("account.list", {}, rep.cookie, null)).statusCode).toBe(403);
    expect((await cmd("account.list", {}, rep.cookie, "https://evil.example")).statusCode).toBe(403);
    await su.query("delete from memberships where tenant_id = $1 and user_id = $2", [T1, viewer.userId]);
    expect((await cmd("account.list", {}, viewer.cookie)).statusCode).toBe(401);
  });

  it("lists the commands with their input schemas", async () => {
    expect((await call("GET", "/api/commands")).statusCode).toBe(401);
    const list = await call("GET", "/api/commands", undefined, rep.cookie);
    const items = list.json().items as { name: string; human_only: boolean; input: { type?: string } }[];
    expect(items.find((c) => c.name === "account.create")?.input.type).toBe("object");
    expect(items.find((c) => c.name === "import.preview")?.human_only).toBe(true);
  });

  it("takes a CSV upload on import.preview only; other bodies stay under 1 MiB", async () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => `Company ${i},https://c${i}.example`).join("\n");
    const content = `Company,Web\n${rows}\n`;
    expect(Buffer.byteLength(content)).toBeGreaterThan(1024 * 1024);
    const preview = await cmd("import.preview", { object: "account", file_name: "big.csv", content, mapping: { columns: { Company: "name", Web: "website" } } }, rep.cookie);
    expect(preview.statusCode).toBe(200);
    expect(preview.json().result).toMatchObject({ status: "queued", row_count: 30_000 });
    expect((await cmd("account.create", { name: "x".repeat(1024 * 1024) }, rep.cookie)).statusCode).toBe(413);
  });
});

it("accepts only signed inbound deliveries once and revokes the destination on pause",async()=>{
  clock+=31_000;
  const owner=await signedIn("inbound-owner@example.test","owner");
  const secret=randomBytes(32).toString("hex");
  const send=async(name:string,args:object)=>{
    const res=await cmd("integration."+name,args,owner.cookie);
    expect(res.statusCode,name).toBe(200);
    expect(res.body.includes(secret)).toBe(false);
    return res.json().result;
  };
  const draft={api_name:"push_test",label:{en:"Signed test"},object:"account",run_as:owner.userId,
    settings:{transport:"push",format:"json",basis:"non_personal"},mapping:{source:"push_test",columns:{key:"external_id",company:"name"}}};
  const saved=await send("save",{draft,signing_key:secret});
  const content=JSON.stringify([{key:"test1",company:"Synthetic example"}]);
  const check=await send("check",{...saved,content});
  const active=await send("activate",{id:saved.id,version:check.version,hash:check.sample.review.hash,confirm:true,acknowledge:true});
  const {destination}=await send("get",{id:saved.id});
  const body=JSON.stringify({destination,delivery_id:uuidv7(),content});
  const sign=(timestamp=Math.floor(Date.now()/1000))=>({body,timestamp,signature:signWebhook(secret,timestamp,body)});
  const receive=(payload:object)=>cmd("integration.receive",payload);
  expect((await receive({...sign(),body:body+" "})).statusCode).toBe(403);
  expect((await receive(sign(Math.floor(Date.now()/1000)-301))).statusCode).toBe(403);
  expect((await receive(sign())).statusCode).toBe(202);
  expect((await receive(sign())).statusCode).toBe(409);
  expect((await send("runs",{id:saved.id})).items).toHaveLength(1);
  await send("pause",{id:saved.id,version:active.version});
  expect((await receive(sign())).statusCode).toBe(403);
});

describe("meeting participant commands and signed deliveries", () => {
  const request = {
    target: { subject: "Workshop invitation", type: "meeting" },
    consent: true, language: "en", assistant: "general", url: "https://zoom.us/j/98765432101?pwd=unique-meeting-canary",
  };
  const path = "/api/meetings/events";
  const config = loadConfig({ TERR_PUBLIC_URL: ORIGIN });
  let demo: ReturnType<typeof meetingFixture>;
  let baseline: number;
  let live: FastifyInstance;
  const send = (name: string, input: object, cookie = rep.cookie) => live.inject({
    method: "POST", url: "/api/commands/" + name, payload: input, headers: { cookie: COOKIE + "=" + cookie, origin: ORIGIN },
  });
  const post = (body: ReturnType<typeof demo.event>) => live.inject({ method: "POST", url: path, ...body });
  const get = async (id: string) => (await send("call.get", { id })).json().result;
  beforeEach(async () => {
    // Each case has a fresh provider, with space for exactly two new reservations.
    baseline = (await su.query("select invitations from call_bot_usage where tenant_id=$1", [T1])).rows[0]?.invitations ?? 0;
    demo = meetingFixture(T1, baseline + 2);
    live = await buildServer({ config, auth, pool: appRole, registry: domainRegistry(), meetings: { provider: demo.provider, system } });
  });
  afterEach(async () => { await live.close(); });

  it("defaults off, requires a human editor, validates the link, and refuses unsigned callbacks", async () => {
    expect((await cmd("call.meeting_options", {}, rep.cookie)).json().result.enabled).toBe(false);
    expect((await cmd("call.invite", request, rep.cookie)).statusCode).toBe(403);
    expect((await call("POST", path, {})).statusCode).toBe(404);
    expect((await send("call.meeting_options", {})).json().result.enabled).toBe(true);
    expect((await send("call.invite", { ...request, consent: false })).statusCode).toBe(400);
    expect((await send("call.invite", { ...request, url: "https://example.test/invalid" })).statusCode).toBe(400);
    expect((await send("call.participant_event", {})).statusCode).toBe(404);
    const person = (await loadActor(appRole, { tenantId: T1, userId: rep.userId }))!;
    const services = { meetingBot: { ...demo.provider, defer: () => { throw new Error("Should not send"); } } };
    for (const actor of [
      { ...person, actorType: "agent" as const }, { ...person, actorType: "oauth_client" as const },
      { ...person, pageId: uuidv7() }, { ...person, readOnly: true },
      { ...person, fieldRules: new Map([["activity.body", "hidden" as const]]) },
      { ...person, fieldRules: new Map([["activity.body", "read" as const]]) },
    ]) {
      await expect(runCommand(appRole, domainRegistry(), actor, "call.invite", request, {}, { services }))
        .rejects.toMatchObject({ code: "forbidden" });
    }
    const event = demo.event(uuidv7(), uuidv7(), "bot.in_waiting_room");
    expect((await post({ ...event, payload: event.payload + " " })).statusCode).toBe(403);
    expect((await post(demo.event(uuidv7(), uuidv7(), "bot.done", new Date(), Date.now() - 301_000))).statusCode).toBe(403);
    expect((await post(event)).statusCode).toBe(204);
    expect(demo.calls).toEqual([]);
  });

  it("dispatches once after commit, checks the event route, and automatically saves a signed result exactly once", async () => {
    const attempts = await Promise.all([send("call.invite", request), send("call.invite", request)]);
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const { ticket, id } = attempts.find(r => r.statusCode === 200)!.json().result;
    const [bot, record] = Array.from(demo.meetings.entries())[0]!;
    expect(record.ticket).toBe(ticket);
    expect(demo.calls).toEqual(["/api/v1/bot/"]);
    expect((await su.query("select id from activities where subject='Workshop invitation'")).rows).toEqual([{ id }]);
    expect(await get(id)).toMatchObject({ version: 1, participant: { id: ticket, platform: "zoom", state: "joining" } });
    expect((await send("call.leave", { id, ticket: uuidv7() })).statusCode).toBe(409);
    clock += 31_000;
    const owner = await signedIn("call-owner@example.test", "owner");
    expect((await send("activity.delete", { id, version: 1 }, owner.cookie)).statusCode).toBe(409);
    expect((await send("call.assistant", { id, version: 1, assistant: null })).statusCode).toBe(409);
    expect((await post(demo.event(uuidv7(), ticket, "bot.fatal"))).statusCode).toBe(204);
    expect((await post(demo.event(bot, ticket, "bot.in_waiting_room", new Date(), Date.now(), "svix-"))).statusCode).toBe(204);
    expect((await get(id)).participant.state).toBe("waiting");
    expect((await post(demo.event(bot, ticket, "bot.in_call_recording"))).statusCode).toBe(204);
    await post(demo.event(bot, ticket, "bot.joining_call", new Date(0)));
    expect((await get(id)).participant.state).toBe("capturing");
    const authorized = (await loadActor(appRole, { tenantId: T1, userId: rep.userId }))!;
    const other = { ...authorized, tenantId: uuidv7() };
    for (const table of ["call_participants", "call_bot_usage"]) {
      expect((await appRole.query("select * from " + table)).rows).toHaveLength(0);
      expect((await withActor(appRole, other, db => db.query("select * from " + table))).rows).toHaveLength(0);
      expect((await withActor(appRole, authorized, db => db.query("select * from " + table + " where id=$1",
        [table === "call_participants" ? ticket : T1]))).rows).toHaveLength(1);
    }
    await expect(withActor(appRole, authorized, db => db.query(
      "insert into call_bot_usage(tenant_id,id,period,invitations) values($1,$1,current_date,1)", [other.tenantId])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(withActor(appRole, authorized, db => db.query(
      "insert into call_participants(tenant_id,id,call_id,created_by,revision,platform,meeting_key,state) values($1,$2,$3,app.user_id(),0,'meet',$4,'requesting')",
      [other.tenantId, uuidv7(), id, randomBytes(32)]))).rejects.toMatchObject({ code: "42501" });
    expect((await system.query("select id from call_participants where id=$1", [ticket])).rows).toHaveLength(1);
    await expect(system.query("select meeting_key from call_participants")).rejects.toMatchObject({ code: "42501" });
    record.left = true;
    const done = demo.event(bot, ticket, "transcript.done");
    expect((await post(done)).statusCode).toBe(204);
    expect(await get(id)).toMatchObject({ participant: { state: "saved" }, version: 2, revision: 1,
      transcript: "[00:35] Nora: We agreed to pilot the new schedule.\n[00:48] Leo: I’ll send the workshop schedule on Friday." });
    expect((await system.query("select id from call_participants where id=$1", [ticket])).rows).toHaveLength(0);
    const count = demo.calls.length;
    expect((await send("call.clear_transcript", { id, version: 2, confirm: true })).statusCode).toBe(200);
    expect((await post(done)).statusCode).toBe(204);
    expect((await post(demo.event(bot, ticket, "bot.done"))).statusCode).toBe(204);
    expect(demo.calls.length).toBe(count);
    expect(await get(id)).toMatchObject({ version: 3, transcript: null });
    expect((await send("activity.delete", { id, version: 1 }, owner.cookie)).statusCode).toBe(200);
    for (const source of ["data from audit_log", "payload from outbox", "* from call_participants"]) {
      const content = JSON.stringify((await su.query("select " + source)).rows);
      expect(content).not.toContain("unique-meeting-canary");
      expect(content).not.toContain("zoom.us/j/");
      expect(content).not.toContain("pilot the new schedule");
    }
  });

  it("recovers a lost POST response without resending the invitation and honors the daily cap across calls", async () => {
    demo.interrupt();
    const existing = (await send("activity.create", { type: "call", subject: "Existing call" })).json().result;
    const retry = { ...request, target: { id: existing.id, version: 0 } };
    const invited = await send("call.invite", retry);
    expect(invited.statusCode).toBe(200);
    const { id, ticket } = invited.json().result;
    expect((await get(id)).participant.state).toBe("uncertain");
    expect((await send("call.invite", retry)).statusCode).toBe(409);
    expect((await send("call.check_participant", { id, ticket })).statusCode).toBe(200);
    expect((await get(id)).participant.state).toBe("waiting");
    expect((await send("call.leave", { id, ticket })).statusCode).toBe(200);
    expect((await get(id)).participant.state).toBe("leaving");
    expect((await send("call.clear_transcript", { id, version: 1, confirm: true })).statusCode).toBe(200);
    expect((await send("call.check_participant", { id, ticket })).statusCode).toBe(200);
    expect(await get(id)).toMatchObject({ transcript: null, participant: { state: "preserved" } });
    expect(demo.meetings.size).toBe(1);
    const pair = await Promise.all(["abc-defg-hij", "xyz-efgh-ijk"].map(code => send("call.invite",
      { ...request, url: "https://meet.google.com/" + code })));
    expect(pair.map(r => r.statusCode).sort()).toEqual([200, 503]);
    expect(pair.find(r => r.statusCode === 503)?.json().error).toBe("budget_exhausted");
    expect(demo.meetings.size).toBe(2);
    expect((await su.query("select invitations from call_bot_usage where tenant_id=$1", [T1])).rows[0].invitations).toBe(baseline + 2);
  });
});
