import { decryptSecret, signWebhook } from "@terr/core";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { Pool, PoolClient } from "pg";
import { BlockedAddressError, guardedLookup, isPublicAddress } from "./ssrf.js";

/** Initial defaults (D13), not measured. */
export const WEBHOOK_DEFAULTS = {
  batch: 50,
  timeoutMs: 10_000,
  /** A claimed delivery is hidden from other workers this long (must exceed timeoutMs). */
  leaseMs: 120_000,
  maxAttempts: 10,
  backoffBaseMs: 30_000,
  backoffMaxMs: 6 * 3_600_000,
};

/** Delay before attempt n+1 after n failed attempts: 30 s, 1 min, 2 min, ... capped at 6 h. */
export function backoffMs(failedAttempts: number, base = WEBHOOK_DEFAULTS.backoffBaseMs, max = WEBHOOK_DEFAULTS.backoffMaxMs): number {
  return Math.min(max, base * 2 ** Math.max(0, failedAttempts - 1));
}

async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

/**
 * Fans pending outbox events out to the tenant's matching active endpoints, and marks them dispatched,
 * in ONE transaction: an event is turned into deliveries exactly once. Runs as terr_system.
 */
export async function dispatchOutbox(pool: Pool, batch = WEBHOOK_DEFAULTS.batch): Promise<{ events: number; deliveries: number }> {
  return tx(pool, async (c) => {
    const events = (
      await c.query<{ tenant_id: string; id: string; type: string; payload: unknown }>(
        `select tenant_id, id, type, payload from outbox where dispatched_at is null
          order by created_at limit $1 for update skip locked`,
        [batch],
      )
    ).rows;
    let deliveries = 0;
    for (const e of events) {
      const res = await c.query(
        `insert into webhook_deliveries (tenant_id, id, endpoint_id, event_id, event_type, payload)
         select e.tenant_id, uuidv7(), e.id, $2, $3, $4 from webhook_endpoints e
          where e.tenant_id = $1 and e.active and ($3 = any(e.event_types) or '*' = any(e.event_types))
         on conflict (tenant_id, endpoint_id, event_id) do nothing`,
        [e.tenant_id, e.id, e.type, JSON.stringify(e.payload)],
      );
      deliveries += res.rowCount ?? 0;
      await c.query("update outbox set dispatched_at = now(), attempts = attempts + 1 where tenant_id = $1 and id = $2", [e.tenant_id, e.id]);
    }
    return { events: events.length, deliveries };
  });
}

export interface SendOptions {
  key: Buffer;
  /** Local development only: allow http:// and private addresses (e.g. a receiver on localhost). */
  allowPrivate?: boolean;
  now?: () => number;
  batch?: number;
  timeoutMs?: number;
  maxAttempts?: number;
}

interface Claimed {
  tenant_id: string;
  id: string;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
  created_at: Date;
  url: string;
  secret_enc: string;
  active: boolean;
}

export type SendOutcome = { ok: true; status: number } | { ok: false; status?: number; error: string };

/** POSTs once. Never follows redirects; never reads more than it must of the response. */
export function postWebhook(url: string, body: string, headers: Record<string, string>, opts: { timeoutMs: number; allowPrivate: boolean }): Promise<SendOutcome> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return Promise.resolve({ ok: false, error: "invalid_url" });
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && opts.allowPrivate)) return Promise.resolve({ ok: false, error: "insecure_url" });
  if (u.username || u.password) return Promise.resolve({ ok: false, error: "invalid_url" });
  // IP literals skip DNS lookup, so check them here.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !opts.allowPrivate && !isPublicAddress(host)) return Promise.resolve({ ok: false, error: "blocked_address" });

  const send = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    const req = send(
      u,
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "user-agent": "Terr-Webhooks/1" },
        lookup: guardedLookup(opts.allowPrivate),
        timeout: opts.timeoutMs,
      },
      (res) => {
        res.resume(); // discard the body; we never store or log it
        const status = res.statusCode ?? 0;
        resolve(status >= 200 && status < 300 ? { ok: true, status } : { ok: false, status, error: `http_${status}` });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err: Error & { code?: string }) =>
      resolve({ ok: false, error: err instanceof BlockedAddressError || err.code === "EBLOCKED" ? "blocked_address" : err.message === "timeout" ? "timeout" : "network" }),
    );
    req.end(body);
  });
}

/** Claims due deliveries (lease), sends them signed, and records the result. Returns counts. */
export async function sendDueDeliveries(pool: Pool, opts: SendOptions): Promise<{ delivered: number; failed: number; dead: number }> {
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? WEBHOOK_DEFAULTS.timeoutMs;
  const maxAttempts = opts.maxAttempts ?? WEBHOOK_DEFAULTS.maxAttempts;

  const claimed = await tx(pool, async (c) =>
    (
      await c.query<Claimed>(
        `with due as (
           select tenant_id, id from webhook_deliveries
            where status = 'pending' and next_attempt_at <= $1
            order by next_attempt_at limit $2 for update skip locked)
         update webhook_deliveries d set next_attempt_at = $3, attempts = d.attempts + 1
           from due, webhook_endpoints e
          where d.tenant_id = due.tenant_id and d.id = due.id and e.tenant_id = d.tenant_id and e.id = d.endpoint_id
         returning d.tenant_id, d.id, d.endpoint_id, d.event_id, d.event_type, d.payload, d.attempts, d.created_at,
                   e.url, e.secret_enc, e.active`,
        [new Date(now()), opts.batch ?? WEBHOOK_DEFAULTS.batch, new Date(now() + WEBHOOK_DEFAULTS.leaseMs)],
      )
    ).rows,
  );

  const counts = { delivered: 0, failed: 0, dead: 0 };
  for (const d of claimed) {
    let outcome: SendOutcome;
    if (!d.active) {
      outcome = { ok: false, error: "endpoint_disabled" };
    } else {
      const body = JSON.stringify({ id: d.event_id, type: d.event_type, tenant_id: d.tenant_id, created_at: d.created_at.toISOString(), data: d.payload });
      const ts = Math.floor(now() / 1000);
      let secret: string;
      try {
        secret = decryptSecret(opts.key, d.secret_enc, `${d.tenant_id}:${d.endpoint_id}`);
      } catch {
        secret = "";
      }
      outcome = secret
        ? await postWebhook(
            d.url,
            body,
            { "terr-webhook-id": d.event_id, "terr-webhook-timestamp": String(ts), "terr-webhook-signature": signWebhook(secret, ts, body) },
            { timeoutMs, allowPrivate: opts.allowPrivate ?? false },
          )
        : { ok: false, error: "secret_unreadable" };
    }

    if (outcome.ok) {
      counts.delivered++;
      await pool.query(
        "update webhook_deliveries set status = 'delivered', delivered_at = $3, last_status_code = $4, last_error = null where tenant_id = $1 and id = $2",
        [d.tenant_id, d.id, new Date(now()), outcome.status],
      );
      continue;
    }
    const permanent = ["endpoint_disabled", "insecure_url", "invalid_url", "secret_unreadable"].includes(outcome.error);
    const dead = permanent || d.attempts >= maxAttempts;
    if (dead) counts.dead++;
    else counts.failed++;
    await pool.query(
      `update webhook_deliveries set status = $3, next_attempt_at = $4, last_status_code = $5, last_error = $6
        where tenant_id = $1 and id = $2`,
      [d.tenant_id, d.id, dead ? "dead" : "pending", new Date(now() + backoffMs(d.attempts)), outcome.status ?? null, outcome.error],
    );
  }
  return counts;
}

/** Pending proposals past their expiry become `expired` (HANDOVER-aws §15.1). */
export async function expireProposals(pool: Pool): Promise<number> {
  const res = await pool.query("update agent_proposals set status = 'expired', decided_at = now() where status = 'pending' and expires_at < now()");
  return res.rowCount ?? 0;
}
