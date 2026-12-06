import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CommandRegistry, defineCommand, executeCommand, TerrError, type CommandPorts } from "../src/index.js";
import { actor } from "./helpers.js";

const updateDealStage = defineCommand({
  name: "deal.update_stage",
  objectType: "deal",
  kind: "update",
  rbacAction: "update",
  input: z.object({ stage: z.string() }),
  defaultPolicy: "propose",
  touchedFields: () => ["stage"],
  mcp: { profile: "write-propose", releaseState: "ga", description: "Move a deal to another stage" },
  handler: async (_ctx, input) => ({ stage: input.stage }),
});

function ports(policy: "auto" | "propose"): CommandPorts {
  return {
    db: { query: async () => ({ rows: [] }) },
    resolvePolicy: async () => policy,
    readFields: async () => ({ stage: "qualify" }),
    createProposal: vi.fn(async () => ({ proposalId: "p1" })),
    appendAudit: vi.fn(async () => {}),
    emitEvent: vi.fn(async () => {}),
  };
}

const registry = new CommandRegistry().register(updateDealStage);

describe("command layer", () => {
  it("denies without permission", async () => {
    await expect(executeCommand(registry, ports("auto"), actor(), "deal.update_stage", { stage: "won" })).rejects.toThrow(TerrError);
  });

  it("executes, audits and emits under auto policy", async () => {
    const p = ports("auto");
    const out = await executeCommand(registry, p, actor({}, ["deal:update:all"]), "deal.update_stage", { stage: "won" });
    expect(out).toEqual({ status: "executed", result: { stage: "won" } });
    expect(p.appendAudit).toHaveBeenCalledOnce();
    expect(p.emitEvent).toHaveBeenCalledOnce();
  });

  it("creates a proposal with snapshot under propose policy, and needs a one-line summary", async () => {
    const p = ports("propose");
    const a = actor({ actorType: "agent", agentId: "omy-researcher" }, ["deal:update:own"]);
    await expect(executeCommand(registry, p, a, "deal.update_stage", { stage: "won" }, { targetId: "d1" })).rejects.toThrow(/summary/);

    const out = await executeCommand(registry, p, a, "deal.update_stage", { stage: "won" }, { targetId: "d1", summary: "Mark ACME deal won" });
    expect(out).toEqual({ status: "pending_approval", proposalId: "p1" });
    expect(p.createProposal).toHaveBeenCalledWith(a, expect.objectContaining({ snapshot: { stage: "qualify" }, summary: "Mark ACME deal won" }));
    expect(p.appendAudit).not.toHaveBeenCalled();
  });

  it("refuses to register delete/merge/approve commands for MCP", () => {
    const bad = { ...updateDealStage, name: "deal.delete", kind: "delete" as const };
    expect(() => new CommandRegistry().register(bad)).toThrow(/may not be exposed over MCP/);
    const approve = { ...updateDealStage, name: "proposal.approve" };
    expect(() => new CommandRegistry().register(approve)).toThrow(/may not be exposed over MCP/);
  });
});
