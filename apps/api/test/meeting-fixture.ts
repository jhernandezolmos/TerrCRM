/** Only used by the local test servers. No network, vendor account or real meeting. */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { loadConfig } from "../src/config.js";
import { createRecall } from "../src/recall.js";

const origin = "https://eu-central-1.recall.ai";
export function meetingFixture(tenant: string, limit = 50) {
  const secret = randomBytes(32);
  const meetings = new Map<string, { ticket: string; checks: number; left: boolean }>();
  const calls: string[] = [];
  let interrupted = false;
  const provider = createRecall(loadConfig({
    TERR_RECALL_API_KEY: randomBytes(32).toString("base64"),
    TERR_RECALL_WEBHOOK_SECRET: "whsec_" + secret.toString("base64"),
    TERR_RECALL_WORKSPACES: tenant, TERR_RECALL_DAILY_LIMIT: String(limit), TERR_RECALL_MAX_MINUTES: "30",
  }), async (input, init) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.pathname === "/api/v1/bot/" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      const id = randomUUID();
      meetings.set(id, { ticket: body.metadata.terr_invite, checks: 0, left: false });
      if (interrupted) { interrupted = false; throw new Error("Lost response"); }
      return Response.json({ id, metadata: body.metadata }, { status: 201 });
    }
    if (url.pathname === "/api/v1/bot/") {
      const ticket = url.searchParams.get("metadata__terr_invite");
      const results = [...meetings].filter(([, m]) => m.ticket === ticket).map(([id]) => ({ id, metadata: { terr_invite: ticket } }));
      return Response.json({ results });
    }
    if (url.pathname === "/api/v1/download/transcript") return Response.json([
      { participant: { name: "Nora" }, words: [{ text: "We agreed to pilot the new schedule.", start_timestamp: { relative: 35.6 } }] },
      { participant: { name: "Leo" }, words: [{ text: "I’ll send the workshop schedule on Friday.", start_timestamp: { relative: 48.3 } }] },
    ]);
    const id = url.pathname.split("/")[4]!;
    const record = meetings.get(id);
    if (!record) return Response.json({}, { status: 404 });
    if (url.pathname.endsWith("/leave_call/")) { record.left = true; return new Response(null, { status: 204 }); }
    return Response.json({
      id, metadata: { terr_invite: record.ticket },
      status_changes: [{ code: record.left ? "done" : record.checks++ === 0 ? "in_waiting_room" : "in_call_recording", created_at: new Date().toISOString() }],
      recordings: record.left ? [{ media_shortcuts: { transcript: {
        status: { code: "done" }, data: { download_url: origin + "/api/v1/download/transcript?token=sample" },
      } } }] : [],
    });
  })!;
  function event(id: string, ticket: string, name: string, at = new Date(), signed = Date.now(), family = "webhook-") {
    const payload = JSON.stringify({ event: name, data: { bot: { id, metadata: { terr_invite: ticket } }, data: { updated_at: at.toISOString() } } }, null, 2);
    const timestamp = String(Math.floor(signed / 1000));
    const message = randomUUID();
    const signature = createHmac("sha256", secret).update([message, timestamp, payload].join(".")).digest("base64");
    return { payload, headers: { "content-type": "application/json", [family+"id"]: message, [family+"timestamp"]: timestamp,
      [family+"signature"]: "v1,ignored v1," + signature } };
  }
  return { provider, meetings, event, calls, interrupt: () => { interrupted = true; } };
}
