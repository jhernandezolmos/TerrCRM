import { describe, expect, it } from "vitest";
import { appendEntry, canonicalJson, GENESIS_HASH, hashEntry, verifyChain, type AuditEntry } from "../src/index.js";

const body = (n: number) => ({
  tenantId: "t1",
  at: `2026-12-05T00:00:0${n}Z`,
  actor: { userId: "u1", actorType: "user" },
  command: "account.update",
  objectType: "account",
  data: { n },
});

describe("audit hash chain", () => {
  it("canonical JSON sorts keys and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, 1] } })).toBe('{"a":{"c":[2,1]},"b":1}');
  });

  it("verifies an intact chain and detects tampering", () => {
    const chain: AuditEntry[] = [];
    for (let i = 0; i < 3; i++) chain.push(appendEntry(chain.at(-1) ?? null, body(i)));
    expect(verifyChain(chain)).toEqual({ ok: true, count: 3, redacted: 0 });

    const tampered = chain.map((e) => ({ ...e }));
    tampered[1] = { ...tampered[1]!, data: { n: 99 } };
    expect(verifyChain(tampered)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "data mismatch" });
    tampered[1] = { ...chain[1]!, command: "account.delete" };
    expect(verifyChain(tampered)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "hash mismatch" });

    expect(verifyChain([chain[0]!, chain[2]!])).toMatchObject({ ok: false, reason: "sequence gap" });
  });

  it("still verifies after an entry's data is redacted (D26); the digest cannot be swapped", () => {
    const chain: AuditEntry[] = [];
    for (let i = 0; i < 3; i++) chain.push(appendEntry(chain.at(-1) ?? null, body(i)));
    const redacted = chain.map((e) => ({ ...e }));
    redacted[1] = { ...redacted[1]!, data: null, redacted: true };
    expect(verifyChain(redacted)).toEqual({ ok: true, count: 3, redacted: 1 });
    redacted[1] = { ...redacted[1]!, dataSha256: "0".repeat(64) };
    expect(verifyChain(redacted)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "hash mismatch" });
  });

  it("verifies entries written before D26 (version 1) and refuses to treat them as redacted", () => {
    const b = { ...body(0), seq: 1 };
    const v1: AuditEntry = { ...b, prevHash: GENESIS_HASH, hash: hashEntry(GENESIS_HASH, b), version: 1 };
    const next = appendEntry(v1, body(1));
    expect(verifyChain([v1, next])).toEqual({ ok: true, count: 2, redacted: 0 });
    expect(verifyChain([{ ...v1, data: null, redacted: true }, next])).toMatchObject({ ok: false, reason: "version 1 entries cannot be redacted" });
  });
});
