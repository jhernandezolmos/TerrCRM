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
    readFields: vi.fn(async () => ({ stage: "qualify" })),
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

  it("takes the object from the input for commands that serve many objects", async () => {
    const updateRecord = defineCommand({
      name: "record.update",
      objectType: "record",
      objectTypeOf: (i: { object: string; stage: string }) => i.object,
      kind: "update",
      rbacAction: "update",
      input: z.object({ object: z.string(), stage: z.string() }),
      defaultPolicy: "propose",
      touchedFields: () => ["stage"],
      event: (o) => `${o}.changed`,
      handler: async (_ctx, input) => ({ stage: input.stage }),
    });
    const reg = new CommandRegistry().register(updateRecord);
    const call = { object: "project", stage: "won" };
    // Permission on the generic name means nothing; the object's own permission counts.
    await expect(executeCommand(reg, ports("auto"), actor({}, ["record:update:all"]), "record.update", call)).rejects.toThrow(/may not update project/);
    const p = ports("auto");
    await executeCommand(reg, p, actor({}, ["project:update:all"]), "record.update", call);
    expect(p.appendAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ objectType: "project" }));
    expect(p.emitEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "project.changed" }));
    const q = ports("propose");
    const a = actor({ actorType: "agent", agentId: "omy" }, ["project:update:own"]);
    await executeCommand(reg, q, a, "record.update", call, { targetId: "r1", summary: "Win it" });
    expect(q.readFields).toHaveBeenCalledWith("project", "r1", ["stage"]);
    expect(q.createProposal).toHaveBeenCalledWith(a, expect.objectContaining({ objectType: "project" }));
  });

  it("keeps human-only commands from agents and MCP, and audits a redacted input", async () => {
    const upload = defineCommand({
      name: "import.preview",
      objectType: "contact",
      kind: "create",
      rbacAction: "create",
      humanOnly: true,
      auditInput: (i: { content: string }) => ({ bytes: i.content.length }),
      input: z.object({ content: z.string() }),
      defaultPolicy: "auto",
      handler: async () => ({ ok: true }),
    });
    const reg = new CommandRegistry().register(upload);
    const agent = actor({ actorType: "agent", agentId: "omy" }, ["contact:create:all"]);
    await expect(executeCommand(reg, ports("auto"), agent, "import.preview", { content: "a,b" })).rejects.toThrow(/only a signed-in user may run import.preview/);
    const limited = { ...actor({}, ["contact:create:all"]), limit: new Set(["contact:create:all" as const]) };
    await expect(executeCommand(reg, ports("auto"), limited, "import.preview", { content: "a,b" })).rejects.toThrow(TerrError);
    const p = ports("auto");
    await executeCommand(reg, p, actor({}, ["contact:create:all"]), "import.preview", { content: "secret,data" });
    expect(p.appendAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ input: { bytes: 11 } }));
    expect(() => new CommandRegistry().register({ ...upload, mcp: updateDealStage.mcp })).toThrow(/may not be exposed over MCP/);
  });

  it("refuses to register delete/merge/approve commands for MCP", () => {
    const bad = { ...updateDealStage, name: "deal.delete", kind: "delete" as const };
    expect(() => new CommandRegistry().register(bad)).toThrow(/may not be exposed over MCP/);
    const approve = { ...updateDealStage, name: "proposal.approve" };
    expect(() => new CommandRegistry().register(approve)).toThrow(/may not be exposed over MCP/);
  });
});
