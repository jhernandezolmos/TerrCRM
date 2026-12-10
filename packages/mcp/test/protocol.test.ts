import { TerrError } from "@terr/core";
import { describe, expect, it } from "vitest";
import { handleMcpMessage, SUPPORTED_PROTOCOL_VERSIONS, type McpSession, type ToolOutcome } from "../src/index.js";

const annotations = (read: boolean) => ({ readOnlyHint: read, destructiveHint: false, idempotentHint: read, openWorldHint: !read });
const calls: { command: string; input: unknown; opts: unknown }[] = [];
const session = (outcome: () => Promise<ToolOutcome>): McpSession => ({
  catalogue: [
    { name: "account_get", command: "account.get", description: "Get", inputSchema: { type: "object" }, annotations: annotations(true) },
    { name: "account_update", command: "account.update", description: "Update", inputSchema: { type: "object" }, annotations: annotations(false) },
  ],
  call: async (command, input, opts) => {
    calls.push({ command, input, opts });
    return outcome();
  },
});
const executed = session(async () => ({ status: "executed", result: { id: "a1", name: "Acme" } }));
const msg = (method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 7, method, params });

describe("MCP protocol (D33)", () => {
  it("initialize negotiates the version and announces tools only", async () => {
    expect(await handleMcpMessage(msg("initialize", { protocolVersion: "2025-06-18" }), executed)).toMatchObject({
      id: 7,
      result: { protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "terr" } },
    });
    expect(await handleMcpMessage(msg("initialize", { protocolVersion: "1999-01-01" }), executed)).toMatchObject({ result: { protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0] } });
  });

  it("notifications get no answer; batches, unknown methods and unknown tools are JSON-RPC errors", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, executed)).toBeNull();
    expect(await handleMcpMessage([msg("ping")], executed)).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await handleMcpMessage(msg("prompts/list"), executed)).toMatchObject({ error: { code: -32601 } });
    expect(await handleMcpMessage(msg("tools/call", { name: "account_delete" }), executed)).toMatchObject({ error: { code: -32602 } });
    expect(await handleMcpMessage(msg("ping"), executed)).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });

  it("lists the session's catalogue", async () => {
    const out = await handleMcpMessage(msg("tools/list"), executed);
    expect((out?.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(["account_get", "account_update"]);
  });

  it("calls a read with its arguments; a write passes summary and target, and reports the proposal", async () => {
    calls.length = 0;
    expect(await handleMcpMessage(msg("tools/call", { name: "account_get", arguments: { id: "a1", summary: "ignored" } }), executed)).toMatchObject({
      result: { structuredContent: { name: "Acme" }, content: [{ type: "text" }] },
    });
    expect(calls[0]).toEqual({ command: "account.get", input: { id: "a1" }, opts: {} });
    const proposing = session(async () => ({ status: "pending_approval", proposalId: "p1" }));
    expect(await handleMcpMessage(msg("tools/call", { name: "account_update", arguments: { id: "a1", version: 1, name: "B", summary: "Rename" } }), proposing)).toMatchObject({
      result: { structuredContent: { status: "pending_approval", proposal_id: "p1" } },
    });
    expect(calls[1]).toEqual({ command: "account.update", input: { id: "a1", version: 1, name: "B" }, opts: { summary: "Rename", targetId: "a1" } });
  });

  it("command errors are tool results the model can read; anything else is an opaque internal error", async () => {
    const refused = session(async () => {
      throw new TerrError("forbidden", "may not read account");
    });
    expect(await handleMcpMessage(msg("tools/call", { name: "account_get", arguments: { id: "a1" } }), refused)).toMatchObject({
      result: { isError: true, structuredContent: { error: "forbidden" } },
    });
    const broken = session(async () => {
      throw new Error("connection to 10.0.0.1 lost: secret detail");
    });
    const out = await handleMcpMessage(msg("tools/call", { name: "account_get", arguments: { id: "a1" } }), broken);
    expect(out).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32603, message: "internal error" } });
  });
});
