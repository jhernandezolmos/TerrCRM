/**
 * Webhooks (D13) on a REAL Postgres with a local HTTP receiver: outbox -> deliveries (exactly once) ->
 * signed POST -> retries with backoff -> dead letter; tenant isolation of the delivery log; proposal expiry.
 * Needs TERR_TEST_DATABASE_URL (see packages/db/test/rls.int.test.ts).
 */
import { encryptSecret, verifyWebhook } from "@terr/core";
import { migrate } from "@terr/db";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteExpiredShares } from "../src/shares.js";
import { dispatchOutbox, expireProposals, sendDueDeliveries } from "../src/webhooks.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) throw new Error("TERR_TEST_DATABASE_URL is required for real-Postgres tests");

const dbName = `terr_hooks_${Date.now()}`;
const T1 = "00000000-0000-7000-8000-000000000001";
const T2 = "00000000-0000-7000-8000-000000000002";
const KEY = randomBytes(32);

let admin: pg.Client;
let su: pg.Pool;
let system: pg.Pool;
let appRole: pg.Pool;
let receiver: Server;
let base = "";
// Fake clock for the worker, a minute ahead of the database so fresh deliveries are due (never a fixed date).
let clock = Date.now() + 60_000;
const received: { path: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let respondWith = 200;

const ignoreTeardownKill = (err: Error & { code?: string }) => {
  if (err.code !== "57P01") throw err;
};

const opts = () => ({ key: KEY, allowPrivate: true, now: () => clock, timeoutMs: 2000 });

async function endpoint(tenantId: string, path: string, types: string[], secret = "whsec_test"): Promise<string> {
  const id = (await su.query("select uuidv7() as id")).rows[0].id;
  await su.query("insert into webhook_endpoints (tenant_id, id, url, event_types, secret_enc) values ($1, $2, $3, $4, $5)", [
    tenantId,
    id,
    `${base}${path}`,
    types,
    encryptSecret(KEY, secret, `${tenantId}:${id}`),
  ]);
  return id;
}

async function event(tenantId: string, type: string, payload: unknown): Promise<string> {
  return (await su.query("insert into outbox (tenant_id, id, type, payload) values ($1, uuidv7(), $2, $3) returning id", [tenantId, type, payload])).rows[0].id;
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
  await su.query("insert into tenants (id, name) values ($1, 'one'), ($2, 'two')", [T1, T2]);
  system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system" });
  system.on("error", ignoreTeardownKill);
  appRole = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app" });
  appRole.on("error", ignoreTeardownKill);

  receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      received.push({ path: req.url ?? "", headers: req.headers, body });
      res.statusCode = respondWith;
      res.end("not stored");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => receiver?.close(r));
  await appRole?.end();
  await system?.end();
  await su?.end();
  await admin?.query(`drop database if exists ${dbName} with (force)`);
  await admin?.end();
});

beforeEach(async () => {
  received.length = 0;
  respondWith = 200;
  await su.query("delete from webhook_deliveries");
  await su.query("delete from webhook_endpoints");
  await su.query("update outbox set dispatched_at = now() where dispatched_at is null");
});

describe("webhook delivery", () => {
  it("delivers a signed event to every matching endpoint, once", async () => {
    await endpoint(T1, "/all", ["*"]);
    await endpoint(T1, "/accounts", ["account.create"]);
    await endpoint(T1, "/deals", ["deal.update"]);
    await endpoint(T2, "/other-tenant", ["*"]);
    const eventId = await event(T1, "account.create", { id: "a1", name: "Acme" });

    expect(await dispatchOutbox(system)).toEqual({ events: 1, deliveries: 2 });
    expect(await dispatchOutbox(system)).toEqual({ events: 0, deliveries: 0 }); // exactly once
    expect(await sendDueDeliveries(system, opts())).toEqual({ delivered: 2, failed: 0, dead: 0 });
    expect(received.map((r) => r.path).sort()).toEqual(["/accounts", "/all"]);

    for (const r of received) {
      const ts = Number(r.headers["terr-webhook-timestamp"]);
      expect(r.headers["terr-webhook-id"]).toBe(eventId);
      expect(verifyWebhook("whsec_test", ts, r.body, String(r.headers["terr-webhook-signature"]), ts)).toBe(true);
      expect(JSON.parse(r.body)).toMatchObject({ id: eventId, type: "account.create", tenant_id: T1, data: { id: "a1", name: "Acme" } });
    }
    expect(await sendDueDeliveries(system, opts())).toEqual({ delivered: 0, failed: 0, dead: 0 });
  });

  it("concurrent dispatchers never duplicate deliveries", async () => {
    await endpoint(T1, "/all", ["*"]);
    for (let i = 0; i < 20; i++) await event(T1, "account.create", { i });
    await Promise.all([dispatchOutbox(system, 7), dispatchOutbox(system, 7), dispatchOutbox(system, 7), dispatchOutbox(system, 7)]);
    const n = (await su.query("select count(*)::int as n, count(distinct event_id)::int as d from webhook_deliveries")).rows[0];
    expect(n).toEqual({ n: 20, d: 20 });
  });

  it("retries failures with backoff, then succeeds; the event id stays the same", async () => {
    await endpoint(T1, "/flaky", ["*"]);
    await event(T1, "deal.update", { id: "d1" });
    await dispatchOutbox(system);

    respondWith = 500;
    expect(await sendDueDeliveries(system, opts())).toEqual({ delivered: 0, failed: 1, dead: 0 });
    const row = (await su.query("select status, attempts, last_status_code, last_error, next_attempt_at from webhook_deliveries")).rows[0];
    expect(row).toMatchObject({ status: "pending", attempts: 1, last_status_code: 500, last_error: "http_500" });
    expect(row.next_attempt_at.getTime()).toBe(clock + 30_000);

    expect(await sendDueDeliveries(system, opts())).toEqual({ delivered: 0, failed: 0, dead: 0 }); // not due yet
    clock += 31_000;
    respondWith = 204;
    expect(await sendDueDeliveries(system, opts())).toEqual({ delivered: 1, failed: 0, dead: 0 });
    expect(received[0]!.headers["terr-webhook-id"]).toBe(received[1]!.headers["terr-webhook-id"]);
  });

  it("gives up after the maximum attempts (dead letter)", async () => {
    await endpoint(T1, "/down", ["*"]);
    await event(T1, "deal.update", { id: "d2" });
    await dispatchOutbox(system);
    respondWith = 503;
    for (let i = 0; i < 3; i++) {
      await sendDueDeliveries(system, { ...opts(), maxAttempts: 3 });
      clock += 7 * 3_600_000;
    }
    expect((await su.query("select status, attempts from webhook_deliveries")).rows[0]).toEqual({ status: "dead", attempts: 3 });
  });

  it("drops deliveries for a disabled endpoint, and refuses private addresses unless allowed", async () => {
    const off = await endpoint(T1, "/off", ["*"]);
    await event(T1, "account.create", {});
    await dispatchOutbox(system);
    await su.query("update webhook_endpoints set active = false where id = $1", [off]);
    expect(await sendDueDeliveries(system, opts())).toEqual({ delivered: 0, failed: 0, dead: 1 });

    await su.query("update webhook_endpoints set active = true where id = $1", [off]);
    await event(T1, "account.create", {});
    await dispatchOutbox(system);
    const res = await sendDueDeliveries(system, { ...opts(), allowPrivate: false });
    expect(res.delivered).toBe(0);
    // http:// in production is permanent: dead-lettered at once, nothing sent.
    expect((await su.query("select status, last_error from webhook_deliveries order by created_at desc, id desc limit 1")).rows[0]).toEqual({
      status: "dead",
      last_error: "insecure_url",
    });
    expect(received).toHaveLength(0);
  });

  it("a tenant sees only its own delivery log", async () => {
    await endpoint(T1, "/a", ["*"]);
    await endpoint(T2, "/b", ["*"]);
    await event(T1, "x.create", {});
    await event(T2, "x.create", {});
    await dispatchOutbox(system);
    const c = await appRole.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.tenant_id', $1, true)", [T1]);
      const rows = (await c.query("select tenant_id from webhook_deliveries")).rows;
      expect(rows).toEqual([{ tenant_id: T1 }]);
      await expect(c.query("update webhook_deliveries set status = 'delivered'")).rejects.toThrow(/permission denied/);
      await c.query("rollback");
    } finally {
      c.release();
    }
  });
});

describe("proposal expiry", () => {
  it("expires pending proposals past their deadline only", async () => {
    await su.query(
      `insert into agent_proposals (tenant_id, id, principal_id, command, target_object, arguments, summary, expires_at) values
       ($1, uuidv7(), uuidv7(), 'deal.update', 'deal', '{}', 'old', now() - interval '1 day'),
       ($1, uuidv7(), uuidv7(), 'deal.update', 'deal', '{}', 'fresh', now() + interval '1 day')`,
      [T1],
    );
    expect(await expireProposals(system)).toBe(1);
    expect((await su.query("select summary, status from agent_proposals order by summary")).rows).toEqual([
      { summary: "fresh", status: "pending" },
      { summary: "old", status: "expired" },
    ]);
  });
});

describe("expired share cleanup", () => {
  it("deletes only shares past expires_at, in every tenant", async () => {
    await su.query(
      `insert into record_shares (tenant_id, id, object_type, record_id, grantee_type, grantee_id, access, granted_by, expires_at, reason) values
       ($1, uuidv7(), 'account', uuidv7(), 'user', uuidv7(), 'read', uuidv7(), now() - interval '1 minute', 'old'),
       ($2, uuidv7(), 'account', uuidv7(), 'user', uuidv7(), 'read', uuidv7(), now() - interval '1 day', 'old t2'),
       ($1, uuidv7(), 'account', uuidv7(), 'user', uuidv7(), 'read', uuidv7(), now() + interval '1 day', 'fresh'),
       ($1, uuidv7(), 'account', uuidv7(), 'team', uuidv7(), 'edit', uuidv7(), null, 'forever')`,
      [T1, T2],
    );
    expect(await deleteExpiredShares(system)).toBe(2);
    expect((await su.query("select reason from record_shares order by reason")).rows.map((r) => r.reason)).toEqual(["forever", "fresh"]);
  });
});
