/**
 * The command API (B7c) over HTTP on a REAL Postgres: a signed-in person runs commands in their active tenant through
 * the one command layer; answers map to HTTP statuses; CSRF origin check; no session, no tenant or a removed
 * membership = 401; the import upload is the only large body. Needs TERR_TEST_DATABASE_URL.
 */
import { AuthService, base32Decode, hotp, totpStep } from "@terr/auth";
import { decryptSecret,encryptSecret,signWebhook,uuidv7 } from "@terr/core";
import { migrate, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
