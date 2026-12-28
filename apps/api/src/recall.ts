/** EU-only meeting participant. We send a normalized attendee URL and a
 * random reservation id, never a CRM title, notes, person or workspace id. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { clockTime, meetingLink, parseTranscript, transcriptLimit, turnLimit, type MeetingAction,
  type ParticipantState } from "@terr/core/calls";
import { BudgetGuard } from "@terr/llm";
import { z } from "zod";
import type { Config } from "./config.js";

const origin = "https://eu-central-1.recall.ai";
const api = origin + "/api/v1/bot/";
const date = z.iso.datetime({ offset: true });
const identity = z.object({ id: z.uuid(), metadata: z.object({ terr_invite: z.uuid() }) });
const webhook = z.object({
  event: z.string(),
  data: z.object({ bot: identity, data: z.object({ updated_at: date }) }),
});
const recording = z.object({
  media_shortcuts: z.object({
    transcript: z.object({
      status: z.object({ code: z.string() }).optional(),
      data: z.object({ download_url: z.string().nullish() }).nullish(),
    }).nullish(),
  }).nullish(),
});
const botInfo = identity.extend({
  status_changes: z.array(z.object({ code: z.string(), created_at: date })).default([]),
  recordings: z.array(recording).default([]),
});
const caption = z.object({
  participant: z.object({ id: z.number().optional(), name: z.string().nullish() }).nullish(),
  words: z.array(z.object({
    text: z.string(), start_timestamp: z.object({ relative: z.number().nonnegative().lt(360000) }).nullish(),
  })),
});
const status = new Map<string, ParticipantState>([
  ["joining_call", "joining"], ["in_waiting_room", "waiting"], ["in_call_not_recording", "admitted"],
  ["recording_permission_denied", "denied"], ["in_call_recording", "capturing"],
  ["call_ended", "processing"], ["done", "processing"], ["fatal", "failed"],
]);
export type BotUpdate = { ticket: string; bot: string | null; state: ParticipantState; at?: string; text?: string; missing?: true };
export type BotNotice = { ticket: string; bot: string; at: string; state: ParticipantState | "retrieve" };
type Headers = Record<string, string | string[] | undefined>;
export interface MeetingProvider {
  enabled(tenantId: string): boolean;
  fingerprint(tenantId: string, url: string): Buffer;
  checkBudget(invitations: number): void;
  verify(headers: Headers, body: Buffer): BotNotice | null;
  perform(action: MeetingAction): Promise<BotUpdate>;
}

// Verify the exact bytes before parsing, with the current or legacy header
// family. Replays within the window are handled by the reservation state.
function verify(key: Buffer, headers: Headers, body: Buffer): BotNotice | null {
  const prefix = headers["webhook-id"] ? "webhook-" : "svix-";
  const id = headers[prefix + "id"];
  const timestamp = headers[prefix + "timestamp"];
  const signatures = headers[prefix + "signature"];
  if (typeof id !== "string" || !id || typeof timestamp !== "string" || !/^\d+$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || typeof signatures !== "string") {
    throw new Error("Unverified event");
  }
  const expected = createHmac("sha256", key).update(id + "." + timestamp + ".").update(body).digest();
  const valid = signatures.split(" ").some(signature => {
    if (!/^v1,[a-zA-Z0-9+/]{43}=$/.test(signature)) return false;
    const supplied = Buffer.from(signature.slice(3), "base64");
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
  if (!valid) throw new Error("Unverified event");
  const parsed = webhook.safeParse(JSON.parse(body.toString("utf8")));
  if (!parsed.success) return null;
  const { event, data } = parsed.data;
  const state = ["bot.done", "transcript.done", "transcript.failed"].includes(event) ? "retrieve" :
    event.startsWith("bot.") ? status.get(event.slice(4)) : undefined;
  return state ? { ticket: data.bot.metadata.terr_invite, bot: data.bot.id, at: data.data.updated_at, state } : null;
}

async function json(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error("Meeting service unavailable");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Meeting response too large");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Provider-signed links are credentials. Do not forward the API key, accept
// arbitrary origins, follow arbitrary redirects or expose them to the client.
async function download(request: typeof fetch, url: string, signal: AbortSignal) {
  for (let n = 0; n < 2; n++) {
    const link = new URL(url);
    const recall = link.origin === origin && /^\/api\/v1\/download\/transcript\/?$/.test(link.pathname);
    const regional = /^recall[a-z0-9-]*\.s3[.-]eu-central-1\.amazonaws\.com$/.test(link.hostname)
      || /^recall[a-z0-9-]*eu-central-1\.s3\.amazonaws\.com$/.test(link.hostname);
    if (link.protocol !== "https:" || link.username || link.password || link.hash || link.port || !(recall || regional)) break;
    const res = await request(link.href, { signal, redirect: "manual" });
    if (recall && [301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel();
      url = res.headers.get("location") ?? "";
    } else return await json(res, 8 * 1024 * 1024);
  }
  throw new Error("Invalid transcript location");
}

function lines(data: unknown, output: string[]) {
  if (!Array.isArray(data)) throw new Error("Invalid transcript");
  let length = output.reduce((n, line) => n + line.length + 1, 0);
  for (const raw of data) {
    const { participant, words } = caption.parse(raw);
    const phrase = words.map(word => word.text).join(" ").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim();
    if (!phrase) continue;
    const name = participant?.name?.replace(/[^\p{L}\p{M}\p{N} _.'’()-]/gu, " ").trim()
      .replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 70).toWellFormed().trim();
    const speaker = name || (participant?.id != null ? "Speaker " + participant.id : "Speaker");
    const start = words[0]?.start_timestamp?.relative;
    const line = (start == null ? "" : "[" + clockTime(start) + "] ") + speaker + ": " + phrase;
    if (output.length >= turnLimit || length + line.length > transcriptLimit) return false;
    output.push(line);
    length += line.length + 1;
  }
  return true;
}

export function createRecall(config: Config, request: typeof fetch = fetch): MeetingProvider | undefined {
  const apiKey = config.TERR_RECALL_API_KEY?.trim();
  const secret = config.TERR_RECALL_WEBHOOK_SECRET?.trim();
  const tenants = new Set((config.TERR_RECALL_WORKSPACES ?? "").split(",").map(s => s.trim()).filter(s => z.uuid().safeParse(s).success));
  const minutes = config.TERR_RECALL_MAX_MINUTES;
  const limit = config.TERR_RECALL_DAILY_LIMIT;
  if (!apiKey || !secret || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret) || !tenants.size || !limit || !minutes) return undefined;
  const key = Buffer.from(secret.slice(6), "base64");
  if (key.length < 16) return undefined;
  const duration = minutes * 60;
  const headers = { Authorization: "Token " + apiKey, Accept: "application/json", "Content-Type": "application/json" };
  const get = async (path: string, signal: AbortSignal) =>
    json(await request(api + path, { headers, signal, redirect: "error" }), 1024 * 1024);

  async function perform(action: MeetingAction): Promise<BotUpdate> {
    const { ticket } = action;
    const signal = AbortSignal.timeout(10_000);
    if (action.kind === "join") {
      const link = meetingLink(action.url);
      if (!link || link.url !== action.url) throw new Error("Invalid attendee link");
      const payload = {
        meeting_url: link.url, bot_name: "Omy (transcribing)", metadata: { terr_invite: ticket },
        recording_config: {
          video_mixed_mp4: null, audio_mixed_mp3: null, meeting_metadata: null, participant_events: null,
          transcript: { provider: { meeting_captions: action.language === "default" ? {} : { language_code: action.language } } },
          retention: { type: "timed", hours: 24 },
        },
        automatic_leave: {
          waiting_room_timeout: 300, noone_joined_timeout: 300, in_call_not_recording_timeout: 120,
          recording_permission_denied_timeout: 30, in_call_recording_timeout: duration,
        },
        chat: { on_bot_join: { send_to: "everyone", message: "Omy is here to save meeting captions to TerrCRM. Please tell the host if you want Omy to leave." } },
      };
      // Never replay an ambiguous POST. The check action can recover the id
      // by the unique metadata value even if the response was lost.
      const res = await request(api, { method: "POST", headers, signal, redirect: "error", body: JSON.stringify(payload) });
      if ([400, 401, 403, 404, 422, 429].includes(res.status)) {
        await res.body?.cancel();
        return { ticket, bot: null, state: "failed" };
      }
      const result = identity.parse(await json(res, 1024 * 1024));
      if (result.metadata.terr_invite !== ticket) throw new Error("Unmatched invitation");
      return { ticket, bot: result.id, state: "joining" };
    }
    let bot = action.bot;
    if (!bot) {
      const page = z.object({ results: z.array(identity).max(1), next: z.string().nullish() })
        .parse(await get("?metadata__terr_invite=" + encodeURIComponent(ticket), signal));
      if (page.next) throw new Error("Ambiguous invitation");
      const found = page.results[0];
      if (!found) return { ticket, bot: null, state: "failed", missing: true };
      if (found.metadata.terr_invite !== ticket) throw new Error("Unmatched invitation");
      bot = found.id;
    }
    const path = z.uuid().parse(bot) + "/";
    if (action.kind === "leave") {
      const res = await request(api + path + "leave_call/", { method: "POST", headers, signal, redirect: "error" });
      await res.body?.cancel();
      if (res.ok) return { ticket, bot, state: "leaving" };
      if (![400, 404, 409].includes(res.status)) throw new Error("Could not request departure");
      // A call may already have ended while the user was requesting leave.
    }
    const info = botInfo.parse(await get(path, signal));
    if (info.id !== bot || info.metadata.terr_invite !== ticket) throw new Error("Unmatched invitation");
    const last = info.status_changes.filter(event => status.has(event.code))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).at(-1);
    const at = last?.created_at;
    if (last?.code !== "done") {
      const state = status.get(last?.code ?? "") ?? "joining";
      if (action.kind === "leave" && !["processing", "failed"].includes(state)) throw new Error("Departure unconfirmed");
      return { ticket, bot, at, state };
    }
    const output: string[] = [];
    for (const recording of info.recordings) {
      const media = recording.media_shortcuts?.transcript;
      if (!media || ["deleted", "failed"].includes(media.status?.code ?? "")) continue;
      if (media.status?.code && media.status.code !== "done") return { ticket, bot, at, state: "processing" };
      const url = media.data?.download_url;
      if (!url) throw new Error("Transcript not ready");
      if (!lines(await download(request, url, signal), output)) return { ticket, bot, at, state: "too_long" };
    }
    if (!output.length) return { ticket, bot, at, state: "empty" };
    const text = output.join("\n");
    if (!parseTranscript(text).turns) throw new Error("Invalid caption text");
    return { ticket, bot, at, state: "saved", text };
  }
  return {
    enabled: tenant => tenants.has(tenant),
    fingerprint: (tenant, url) => {
      // Regional Zoom subdomains, Teams hosts, meeting passcodes and
      // account hints can vary for the same room.
      const platform = meetingLink(url)!.platform;
      const path = decodeURIComponent(new URL(url).pathname);
      const room = platform === "zoom" ? path.replace(/^\/(?:wc(?:\/join)?|j)\/(\d+)(?:\/join)?$/, "/$1") :
        platform === "meet" ? path.replace(/^\/meet\//, "/").toLowerCase() : path;
      return createHmac("sha256", apiKey).update(["terr/meeting", tenant, platform, room].join("/")).digest();
    },
    checkBudget: reserved => BudgetGuard.assertCanSpendUnits(reserved, limit),
    verify: (headers, body) => verify(key, headers, body),
    perform,
  };
}
