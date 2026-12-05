import { describe, expect, it } from "vitest";
import { appendEntry, canonicalJson, verifyChain, type AuditEntry } from "../src/index.js";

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
    expect(verifyChain(chain)).toEqual({ ok: true, count: 3 });

    const tampered = chain.map((e) => ({ ...e }));
    tampered[1] = { ...tampered[1]!, data: { n: 99 } };
    expect(verifyChain(tampered)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "hash mismatch" });

    expect(verifyChain([chain[0]!, chain[2]!])).toMatchObject({ ok: false, reason: "sequence gap" });
  });
});
