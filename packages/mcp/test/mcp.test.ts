import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CommandRegistry, defineCommand } from "@terr/core";
import { TokenBucketLimiter, buildCatalogue } from "../src/index.js";

const noop = async () => ({});
const registry = new CommandRegistry()
  .register(defineCommand({ name: "record.search", objectType: "record", kind: "read", rbacAction: "read", input: z.object({ q: z.string() }), defaultPolicy: "auto", mcp: { profile: "read", releaseState: "ga", description: "Search records" }, handler: noop }))
  .register(defineCommand({ name: "deal.update_stage", objectType: "deal", kind: "update", rbacAction: "update", input: z.object({ stage: z.string() }), defaultPolicy: "propose", mcp: { profile: "write-propose", releaseState: "ga", description: "Move a deal" }, handler: noop }))
  .register(defineCommand({ name: "deal.forecast", objectType: "deal", kind: "read", rbacAction: "read", input: z.object({}), defaultPolicy: "auto", mcp: { profile: "read", releaseState: "beta", description: "Forecast" }, handler: noop }))
  .register(defineCommand({ name: "account.hard_reset", objectType: "account", kind: "overwrite", rbacAction: "admin", input: z.object({}), defaultPolicy: "propose", handler: noop }));

describe("MCP catalogue", () => {
  it("is empty unless the tenant opted in", () => {
    expect(buildCatalogue(registry, "write-propose", { enabled: false, betaTools: true })).toEqual([]);
  });

  it("read profile sees only GA read tools; write-propose adds writes", () => {
    const tenant = { enabled: true, betaTools: false };
    expect(buildCatalogue(registry, "read", tenant).map((t) => t.name)).toEqual(["record_search"]);
    expect(buildCatalogue(registry, "write-propose", tenant).map((t) => t.name)).toEqual(["record_search", "deal_update_stage"]);
    expect(buildCatalogue(registry, "read", { enabled: true, betaTools: true }).map((t) => t.name)).toContain("deal_forecast");
  });

  it("follows the tenant's AI policy: `read` hides an object's writes, `none` all its tools (D31)", () => {
    const tenant = { enabled: true, betaTools: true };
    const policy = (deal: "none" | "read") => ({ objects: new Map([["deal", deal] as const]), blockedFields: new Set<string>(), personalData: false });
    expect(buildCatalogue(registry, "write-propose", tenant, policy("read")).map((t) => t.name)).toEqual(["record_search", "deal_forecast"]);
    expect(buildCatalogue(registry, "write-propose", tenant, policy("none")).map((t) => t.name)).toEqual(["record_search"]);
  });

  it("generates annotations and JSON schema from the registry", () => {
    const [search, update] = buildCatalogue(registry, "write-propose", { enabled: true, betaTools: false });
    expect(search?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(update?.annotations.destructiveHint).toBe(false);
    expect(search?.inputSchema).toMatchObject({ type: "object", properties: { q: { type: "string" } } });
  });
});

describe("TokenBucketLimiter", () => {
  it("allows a burst of 10, then asks to retry", () => {
    let now = 0;
    const l = new TokenBucketLimiter({ now: () => now });
    for (let i = 0; i < 10; i++) expect(l.take("client-a").allowed).toBe(true);
    expect(l.take("client-a")).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(l.take("client-b").allowed).toBe(true);
    now = 1000;
    expect(l.take("client-a").allowed).toBe(true);
  });
});
