/** Sharing commands are web-UI only (AGENTS.md rule 5, security-model §2.4): never MCP, never Omy. */
import { CommandRegistry, defineCommand, executeCommand, type ActorContext, type CommandPorts } from "@terr/core";
import { buildCatalogue } from "@terr/mcp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { domainRegistry, sharingCommands } from "../src/index.js";

const T = "00000000-0000-7000-8000-000000000001";
const U = "00000000-0000-7000-8000-0000000000a1";
const input = { recordId: U, granteeType: "user", granteeId: U, access: "read" };
const ports = {} as CommandPorts; // never reached: the guard comes first

describe("sharing commands", () => {
  it("are registered for accounts", () => {
    const r = domainRegistry();
    expect(r.get("account.share")?.rbacAction).toBe("share");
    expect(r.get("account.unshare")?.event).toBe("record.unshared");
  });

  it("appear in no MCP profile", () => {
    for (const profile of ["read", "write-propose", "admin-propose"] as const) {
      const names = buildCatalogue(domainRegistry(), profile, { enabled: true, betaTools: true }).map((t) => t.name);
      expect(names.filter((n) => n.includes("share"))).toEqual([]);
    }
  });

  it("cannot be exposed over MCP, whatever the definition says", () => {
    const [share] = sharingCommands("account");
    expect(() => new CommandRegistry().register({ ...share!, mcp: { profile: "write-propose", releaseState: "beta", description: "x" } })).toThrow(
      /may not be exposed over MCP/,
    );
    const sneaky = defineCommand({
      name: "account.give_access",
      objectType: "account",
      kind: "update",
      rbacAction: "share",
      input: z.object({}),
      defaultPolicy: "auto",
      mcp: { profile: "write-propose", releaseState: "beta", description: "x" },
      handler: async () => ({}),
    });
    expect(() => new CommandRegistry().register(sneaky)).toThrow(/may not be exposed over MCP/);
  });

  it("refuse agents, OAuth clients and agent-limited actors even with share:all", async () => {
    const owner: ActorContext = { tenantId: T, userId: U, actorType: "user", teamIds: [], permissions: new Set(["*:share:all", "*:read:all"]) };
    const callers: ActorContext[] = [
      { ...owner, actorType: "agent", agentId: "omy-researcher" },
      { ...owner, actorType: "oauth_client", clientId: "c1" },
      { ...owner, limit: new Set(["*:share:all"]) },
    ];
    for (const actor of callers) {
      await expect(executeCommand(domainRegistry(), ports, actor, "account.share", input)).rejects.toMatchObject({ code: "forbidden" });
      await expect(executeCommand(domainRegistry(), ports, actor, "account.unshare", input)).rejects.toMatchObject({ code: "forbidden" });
    }
  });

  it("validate input", async () => {
    const owner: ActorContext = { tenantId: T, userId: U, actorType: "user", teamIds: [], permissions: new Set(["*:share:all"]) };
    await expect(executeCommand(domainRegistry(), ports, owner, "account.share", { ...input, granteeType: "agent" })).rejects.toMatchObject({
      code: "validation_failed",
    });
    await expect(executeCommand(domainRegistry(), ports, owner, "account.share", { ...input, expiresAt: "tomorrow" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });
});
