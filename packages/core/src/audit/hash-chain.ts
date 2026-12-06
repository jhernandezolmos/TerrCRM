import { createHash } from "node:crypto";

/** Tamper-evident audit log: each entry hashes the previous hash + its canonical body. */
export interface AuditBody {
  tenantId: string;
  seq: number;
  at: string;
  actor: { userId: string | null; actorType: string; clientId?: string; agentId?: string; proposalId?: string };
  command: string;
  objectType: string;
  data: unknown;
}

export interface AuditEntry extends AuditBody {
  prevHash: string;
  hash: string;
}

export const GENESIS_HASH = "0".repeat(64);

/** Deterministic JSON: sorted keys, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function hashEntry(prevHash: string, body: AuditBody): string {
  return createHash("sha256").update(prevHash).update("\n").update(canonicalJson(body)).digest("hex");
}

/** Only the previous entry's seq and hash are needed, so a store can pass just the chain head. */
export function appendEntry(prev: Pick<AuditEntry, "seq" | "hash"> | null, body: Omit<AuditBody, "seq">): AuditEntry {
  const prevHash = prev?.hash ?? GENESIS_HASH;
  const full: AuditBody = { ...body, seq: (prev?.seq ?? 0) + 1 };
  return { ...full, prevHash, hash: hashEntry(prevHash, full) };
}

export type VerifyResult = { ok: true; count: number } | { ok: false; brokenAtSeq: number; reason: string };

export function verifyChain(entries: readonly AuditEntry[]): VerifyResult {
  let prevHash = GENESIS_HASH;
  let expectedSeq = 1;
  for (const e of entries) {
    if (e.seq !== expectedSeq) return { ok: false, brokenAtSeq: e.seq, reason: "sequence gap" };
    if (e.prevHash !== prevHash) return { ok: false, brokenAtSeq: e.seq, reason: "prev_hash mismatch" };
    const { prevHash: _p, hash, ...body } = e;
    if (hashEntry(prevHash, body) !== hash) return { ok: false, brokenAtSeq: e.seq, reason: "hash mismatch" };
    prevHash = hash;
    expectedSeq++;
  }
  return { ok: true, count: entries.length };
}
