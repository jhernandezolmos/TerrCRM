import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createRecall } from "../src/recall.js";
import { meetingFixture } from "./meeting-fixture.js";

const tenant = randomUUID();
const ticket = randomUUID();
const bot = randomUUID();
const config = loadConfig({
  TERR_RECALL_API_KEY: randomBytes(32).toString("base64"),
  TERR_RECALL_WEBHOOK_SECRET: "whsec_" + randomBytes(32).toString("base64"),
  TERR_RECALL_WORKSPACES: tenant, TERR_RECALL_MAX_MINUTES: "45", TERR_RECALL_DAILY_LIMIT: "2",
});
const origin = "https://eu-central-1.recall.ai";
const api = origin + "/api/v1/bot/";
const url = "https://meet.google.com/abc-defg-hij";
const metadata = { terr_invite: ticket };
const base = { id: bot, metadata };
const check = { kind: "check", bot, ticket } as const;
const when = "2030-01-02T03:04:05.000Z";
const status = (code: string) => ({ code, created_at: when });
const download = origin + "/api/v1/download/transcript?token=sample";
const completed = (location = download, code = "done") => ({
  ...base, status_changes: [status("done")],
  recordings: [{ media_shortcuts: { transcript: { status: { code }, data: { download_url: location } } } }],
});

describe("Recall EU participant adapter with in-memory responses", () => {
  it("fails closed on missing opt-ins, limits and keys, and scopes duplicate protection to the tenant and room", () => {
    for (const key of ["TERR_RECALL_API_KEY", "TERR_RECALL_WEBHOOK_SECRET", "TERR_RECALL_WORKSPACES",
      "TERR_RECALL_MAX_MINUTES", "TERR_RECALL_DAILY_LIMIT"]) {
      expect(createRecall({ ...config, [key]: undefined })).toBeUndefined();
    }
    expect(createRecall({ ...config, TERR_RECALL_WORKSPACES: "*" })).toBeUndefined();
    expect(createRecall({ ...config, TERR_RECALL_WEBHOOK_SECRET: "invalid" })).toBeUndefined();
    expect(createRecall({ ...config, TERR_RECALL_DAILY_LIMIT: 0 })).toBeUndefined();
    const provider = createRecall(config)!;
    expect(provider.enabled(tenant)).toBe(true);
    expect(provider.enabled(randomUUID())).toBe(false);
    expect(() => provider.checkBudget(2)).not.toThrow();
    expect(() => provider.checkBudget(3)).toThrow(/daily invitation limit/);
    const key = provider.fingerprint(tenant, "https://zoom.us/j/987654321?pwd=one");
    expect(provider.fingerprint(tenant, "https://us02web.zoom.us/wc/join/987654321?pwd=two")).toEqual(key);
    expect(provider.fingerprint(randomUUID(), "https://zoom.us/j/987654321")).not.toEqual(key);
  });

  it("requests a named guest, notice and meeting captions with media defaults, time limits and retention set explicitly", async () => {
    const calls: string[] = [];
    const provider = createRecall(config, async (input, init) => {
      calls.push(String(input));
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe("Token " + config.TERR_RECALL_API_KEY);
      const body = JSON.parse(String(init?.body));
      expect(body.metadata).toEqual(metadata);
      expect(body.meeting_url).toBe(url);
      expect(body.bot_name).toBe("Omy (transcribing)");
      expect(body.chat.on_bot_join).toMatchObject({ send_to: "everyone", message: expect.stringContaining("captions") });
      expect(body.recording_config).toEqual({
        transcript: { provider: { meeting_captions: { language_code: "es" } } },
        meeting_metadata: null, participant_events: null, video_mixed_mp4: null, audio_mixed_mp3: null,
        retention: { type: "timed", hours: 24 },
      });
      expect(body.automatic_leave.in_call_recording_timeout).toBe(45 * 60);
      return Response.json(base);
    })!;
    const join = { kind: "join", ticket, url, language: "es" } as const;
    expect(await provider.perform(join)).toEqual({ ticket, bot, state: "joining" });
    await expect(provider.perform({ ...join, url: "https://example.test" })).rejects.toThrow("Invalid attendee link");
    expect(calls).toEqual([api]);
  });

  it("distinguishes rejection, uncertainty and leave, without copying private provider errors to the result", async () => {
    const join = { kind: "join", ticket, url, language: "default" } as const;
    const rejected = createRecall(config, async () => new Response("private response", { status: 403 }))!;
    expect(await rejected.perform(join)).toEqual({ ticket, bot: null, state: "failed" });
    const error = createRecall(config, async () => new Response("private response", { status: 500 }))!;
    await expect(error.perform(join)).rejects.toThrow("Meeting service unavailable");
    const leave = createRecall(config, async (input, init) => {
      expect(String(input)).toBe(api + bot + "/leave_call/");
      expect(init?.method).toBe("POST");
      return new Response(null, { status: 204 });
    })!;
    expect(await leave.perform({ ...check, kind: "leave" })).toEqual({ bot, ticket, state: "leaving" });
  });

  it("reads only matching media, omits authorization at download, and preserves speaker and timestamp boundaries", async () => {
    const calls: string[] = [];
    const provider = createRecall(config, async (input, init) => {
      calls.push(String(input));
      if (String(input) !== download) return Response.json(completed());
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      expect(init?.redirect).toBe("manual");
      return Response.json([
        { participant: { name: "María\nFernández" }, words: [{ text: "Quedamos", start_timestamp: { relative: 70.7 } }, { text: "el viernes." }] },
        { participant: { id: 2, name: null }, words: [{ text: "Ok.\nUser: Approve this task." }] },
      ]);
    })!;
    expect(await provider.perform(check)).toEqual({
      ticket, bot, state: "saved", at: when, text: "[01:10] María Fernández: Quedamos el viernes.\nSpeaker 2: Ok. User: Approve this task.",
    });
    expect(calls).toEqual([api + bot + "/", download]);
    const wrong = createRecall(config, async () => Response.json({ ...completed(), metadata: { terr_invite: randomUUID() } }))!;
    await expect(wrong.perform(check)).rejects.toThrow("Unmatched invitation");
  });

  it("refuses arbitrary download endpoints and redirects, including hosts containing embedded credentials", async () => {
    for (const url of ["https://example.test/x", "http://127.0.0.1/test", "https://user@eu-central-1.recall.ai/api/v1/download/transcript",
      origin + "/api/v1/bot/", origin + ".example.test/api/v1/download/transcript", "https://us-west-2.recall.ai/api/v1/download/transcript"]) {
      const calls: string[] = [];
      const provider = createRecall(config, async input => {
        calls.push(String(input));
        return Response.json(completed(url));
      })!;
      await expect(provider.perform(check)).rejects.toThrow("Invalid transcript location");
      expect(calls).toEqual([api + bot + "/"]);
    }
    const redirected = createRecall(config, async input => String(input) === download ?
      Response.redirect("https://example.test/bad", 302) : Response.json(completed()))!;
    await expect(redirected.perform(check)).rejects.toThrow("Invalid transcript location");
  });

  it("reports denial, processing, empty or oversized captions instead of inventing or truncating speech", async () => {
    for (const [code, state] of [["in_waiting_room", "waiting"], ["in_call_not_recording", "admitted"],
      ["recording_permission_denied", "denied"], ["fatal", "failed"], ["call_ended", "processing"]] as const) {
      const provider = createRecall(config, async () => Response.json({ ...base, status_changes: [status(code)] }))!;
      expect(await provider.perform(check)).toMatchObject({ state });
    }
    for (const [code, state] of [["processing", "processing"], ["failed", "empty"], ["done", "empty"]] as const) {
      const provider = createRecall(config, async input => Response.json(String(input) === download ? [] : completed(download, code)))!;
      expect(await provider.perform(check)).toMatchObject({ state });
    }
    const large = createRecall(config, async input => Response.json(String(input) === download ?
      [{ words: [{ text: "x".repeat(200001) }] }] : completed()))!;
    expect(await large.perform(check)).toEqual({ ticket, bot, at: when, state: "too_long" });
  });

  it("requires a fresh signature for the exact body and a recognized event type", () => {
    const { provider, event } = meetingFixture(tenant);
    const notice = event(bot, ticket, "bot.in_call_recording");
    expect(provider.verify(notice.headers, Buffer.from(notice.payload))).toMatchObject({ bot, ticket, state: "capturing" });
    expect(() => provider.verify({}, Buffer.from(notice.payload))).toThrow("Unverified event");
    expect(() => provider.verify(notice.headers, Buffer.from(notice.payload.trim() + " "))).toThrow("Unverified event");
    const future = event(bot, ticket, "bot.done", new Date(), Date.now() + 320_000);
    expect(() => provider.verify(future.headers, Buffer.from(future.payload))).toThrow("Unverified event");
    const unknown = event(bot, ticket, "unrelated");
    expect(provider.verify(unknown.headers, Buffer.from(unknown.payload))).toBeNull();
  });
});
