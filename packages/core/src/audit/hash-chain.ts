import { createHash } from "node:crypto";

/**
 * Tamper-evident audit log: each entry hashes the previous hash + its canonical body.
 *
 * Version 2 (D26, current): the body carries `dataSha256`, a SHA-256 of the canonical data, instead of the data, so an
 * entry's data can be redacted (GDPR erase) while the chain still verifies; when data is present it must match its
 * digest. Version 1 (entries written before D26) hashed the data itself and can never be redacted.
 */
export interface AuditBody {
  tenantId: string;
  seq: number;
  at: string;
  actor: { userId: string | null; actorType: string; clientId?: string; agentId?: string; proposalId?: string;
    workflowId?: string; workflowVersion?: number; workflowRunId?: string; integrationId?: string; integrationRunId?: string };
  command: string;
  objectType: string;
  /** null only on a redacted version 2 entry. */
  data: unknown;
}

export type AuditHashVersion = 1 | 2;

export interface AuditEntry extends AuditBody {
  prevHash: string;
  hash: string;
  /** Default 1 (entries read from before D26). */
  version?: AuditHashVersion;
  /** Version 2: SHA-256 of canonicalJson(data), kept when the data is redacted. */
  dataSha256?: string;
  redacted?: boolean;
}

export const GENESIS_HASH = "0".repeat(64);
export const AUDIT_HASH_VERSION: AuditHashVersion = 2;

/** Deterministic JSON: sorted keys, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const dataDigest = (data: unknown): string => sha256(canonicalJson(data));

/** Version 1: the body as is. Version 2: the data replaced by its digest. */
export function hashEntry(prevHash: string, body: AuditBody, version: AuditHashVersion = 1, dataSha256?: string): string {
  const { data, ...rest } = body;
  const hashed = version === 1 ? body : { ...rest, dataSha256: dataSha256 ?? dataDigest(data) };
  return createHash("sha256").update(prevHash).update("\n").update(canonicalJson(hashed)).digest("hex");
}

/** Only the previous entry's seq and hash are needed, so a store can pass just the chain head. Writes version 2. */
export function appendEntry(prev: Pick<AuditEntry, "seq" | "hash"> | null, body: Omit<AuditBody, "seq">): AuditEntry {
  const prevHash = prev?.hash ?? GENESIS_HASH;
  const full: AuditBody = { ...body, seq: (prev?.seq ?? 0) + 1 };
  const dataSha256 = dataDigest(full.data);
  return { ...full, prevHash, version: AUDIT_HASH_VERSION, dataSha256, hash: hashEntry(prevHash, full, AUDIT_HASH_VERSION, dataSha256) };
}

export type VerifyResult = { ok: true; count: number; redacted: number } | { ok: false; brokenAtSeq: number; reason: string };

export function verifyChain(entries: readonly AuditEntry[]): VerifyResult {
  let prevHash = GENESIS_HASH;
  let expectedSeq = 1;
  let redacted = 0;
  for (const e of entries) {
    if (e.seq !== expectedSeq) return { ok: false, brokenAtSeq: e.seq, reason: "sequence gap" };
    if (e.prevHash !== prevHash) return { ok: false, brokenAtSeq: e.seq, reason: "prev_hash mismatch" };
    const { prevHash: _p, hash, version = 1, dataSha256, redacted: isRedacted, ...body } = e;
    if (version === 2) {
      if (!dataSha256) return { ok: false, brokenAtSeq: e.seq, reason: "missing data digest" };
      if (isRedacted) redacted++;
      else if (dataDigest(body.data) !== dataSha256) return { ok: false, brokenAtSeq: e.seq, reason: "data mismatch" };
    } else if (isRedacted) return { ok: false, brokenAtSeq: e.seq, reason: "version 1 entries cannot be redacted" };
    if (hashEntry(prevHash, body, version, dataSha256) !== hash) return { ok: false, brokenAtSeq: e.seq, reason: "hash mismatch" };
    prevHash = hash;
    expectedSeq++;
  }
  return { ok: true, count: entries.length, redacted };
}

/** An audit_log row (snake_case columns) as a chain entry. */
export function auditEntryFromRow(r: Record<string, unknown>): AuditEntry {
  return {
    tenantId: r.tenant_id as string,
    seq: Number(r.seq),
    at: (r.at as Date).toISOString(),
    actor: {
      userId: (r.user_id as string | null) ?? null,
      actorType: r.actor_type as string,
      clientId: (r.client_id as string | null) ?? undefined,
      agentId: (r.agent_id as string | null) ?? undefined,
      proposalId: (r.proposal_id as string | null) ?? undefined,
      workflowId: (r.workflow_id as string | null) ?? undefined,
      workflowVersion: (r.workflow_version as number | null) ?? undefined,
      workflowRunId: (r.workflow_run_id as string | null) ?? undefined,
      integrationId: (r.integration_id as string | null) ?? undefined,
      integrationRunId: (r.integration_run_id as string | null) ?? undefined,
    },
    command: r.command as string,
    objectType: r.object_type as string,
    data: r.data ?? null,
    prevHash: r.prev_hash as string,
    hash: r.hash as string,
    version: Number(r.hash_version ?? 1) as AuditHashVersion,
    ...(r.data_sha256 ? { dataSha256: r.data_sha256 as string } : {}),
    ...(r.redacted_at ? { redacted: true } : {}),
  };
}
