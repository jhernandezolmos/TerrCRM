/** Browser-safe, deterministic transcript format. Both the reviewer and the
 * command layer must agree on exactly which source a task refers to. */
export const callTemplates = ["general", "discovery", "support"] as const;
export type CallTemplate = typeof callTemplates[number];
export const transcriptLimit = 200_000;
export const turnLimit = 4_000;
export interface Turn {
  start: number | null; // whole seconds from the start of the call
  speaker: string | null;
  text: string;
}

export type Transcript = { turns: Turn[]; error?: never } | { error: string; turns?: never };

export function clockTime(seconds: number) {
  const part = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return (seconds >= 3600 ? part(seconds / 3600) + ":" : "") + part(seconds / 60 % 60) + ":" + part(seconds % 60);
}

function seconds(value: string) {
  return value.split(/[.,]/, 1)[0]!.split(":").reduce((n, digits) => n * 60 + Number(digits), 0);
}

const stamp = /^(?:\[|\()?((?:\d{1,2}:)?[0-5]?\d:[0-5]\d(?:[.,]\d{1,3})?)(?:\]|\))?(?:\s+|$)/;
const cue = /^((?:\d{1,2}:)?[0-5]\d:[0-5]\d(?:[.,]\d{1,3})?)\s+-->\s+((?:\d{1,2}:)?[0-5]\d:[0-5]\d(?:[.,]\d{1,3})?)(?:\s+.*)?$/;
const speakerLabel = /^([\p{L}\p{N}][\p{L}\p{M}\p{N} _.'’()-]{0,69}):\s+(.+)$/u;
const actionLabel = /^(?:next steps?|actions?|decisions?|follow[- ]?ups?|todo|to-do|questions?|notes?|budget|próximos pasos|tareas?|decisión|acuerdo|aufgaben?|entscheidung)$/iu;

function turn(content: string, start: number | null, speaker: string | null = null): Turn {
  let text = content.trim();
  const match = !speaker && text.match(speakerLabel);
  if (match && !actionLabel.test(match[1]!.trim())) {
    speaker = match[1]!.trim();
    text = match[2]!.trim();
  }
  return { start, speaker, text };
}

// Caption formatting is never HTML. Keep unknown text literal, including markup
// in plain-text input. VTT entities are decoded as text exactly once.
function captionText(value: string) {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: " " };
  return value.replace(/<\/?(?:c(?:\.[^<>\r\n]*)?|b|u|i|ruby|rt|lang(?: [^<>]*)?|v|[\d:.]+)>/gi, "")
    .replace(/&(amp|lt|gt|nbsp);/g, (_, key: string) => entities[key]!).trim();
}

function captions(blocks: string[]): Transcript {
  const turns: Turn[] = [];
  const invalid = { error: "Check the caption timestamps and put a blank line between cues." };
  for (const block of blocks) {
    const lines = block.trim().split("\n").map(line => line.trim());
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0]!)) continue;
    if (/^WEBVTT(?:\s|$)/.test(lines[0]!) && !block.includes("-->")) continue;
    if (!lines[0]!.includes("-->")) lines.shift(); // cue number or label
    const timing = lines.shift()?.match(cue);
    if (!timing || !lines.length || lines.some(line => line.includes("-->"))) return invalid;
    const start = seconds(timing[1]!);
    if (seconds(timing[2]!) < start) return invalid;
    for (const part of lines.join(" ").split(/(?=<v(?:\.[^\s<>]+)?\s)/i)) {
      const voice = part.match(/^<v(?:\.[^\s<>]+)?\s+([^<>]{1,70})>/i);
      const text = captionText(part.slice(voice?.[0].length ?? 0));
      if (text) turns.push(turn(text, start, voice ? captionText(voice[1]!) : null));
      if (turns.length > turnLimit) return tooMany;
    }
  }
  return turns.length ? { turns } : { error: "No spoken captions found." };
}

const tooMany = { error: "Use up to 4,000 speaker turns. Split this transcript into shorter calls." };

export function parseTranscript(raw: string, format?: "vtt" | "srt" | "txt"): Transcript {
  if (raw.length > transcriptLimit) return { error: "Use up to 200,000 characters." };
  if (!raw.isWellFormed() || /[^\t\n\r\u0020-\u{10ffff}]/u.test(raw)) return { error: "Use a UTF-8 text file without control characters." };
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!text) return { error: "Add some spoken text first." };
  if (format === "vtt" || format === "srt" || /^WEBVTT(?:\s|$)/.test(text) || /^[ \t]*\d+:\d+[:\d.,]*[ \t]+-->/m.test(text)) {
    return captions(text.split(/\n[ \t]*\n+/));
  }
  const turns: Turn[] = [];
  let pending: number | null = null;
  for (const line of text.split("\n")) {
    const content = line.trim();
    if (!content) continue;
    const match = content.match(stamp);
    if (match) pending = seconds(match[1]!);
    const words = content.slice(match?.[0].length ?? 0).trim();
    if (!words) continue;
    turns.push(turn(words, pending));
    pending = null;
    if (turns.length > turnLimit) return tooMany;
  }
  return turns.length ? { turns } : { error: "Add words after the timestamps." };
}

/** A link goes only to the meeting participant service. Keep just the
 * attendee parameters needed for the meeting, never a host or account token. */
export const meetingPlatforms = { meet: "Google Meet", zoom: "Zoom", teams: "Microsoft Teams" } as const;
export type MeetingPlatform = keyof typeof meetingPlatforms;
export const captionLanguages = ["default", "en", "es", "de", "fr", "it", "pt", "nl"] as const;
export type CaptionLanguage = typeof captionLanguages[number];

export function meetingLink(input: string): { platform: MeetingPlatform; url: string } | null {
  const value = input.trim();
  if (value.length > 4096 || !/^https:\/\/[a-z0-9.-]+\//i.test(value) ||
      /[\s\\#<>"\p{Cc}]/u.test(value) || /\/(?:\.|%2e){1,2}(?:\/|\?|$)/i.test(value)) return null;
  try {
    const link = new URL(value);
    const host = link.hostname;
    const path = link.pathname.replace(/\/$/, "");
    const clean = new URL(link.origin + path);
    if (host === "meet.google.com" && /^\/(?:meet\/)?[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(path)) {
      return { platform: "meet", url: clean.href };
    }
    const keep = (key: string) => {
      const values = link.searchParams.getAll(key);
      if (!values.length) return true;
      if (values.length > 1 || !/^[\w.~/+=-]{1,512}$/.test(values[0]!)) return false;
      clean.searchParams.set(key, values[0]!);
      return true;
    };
    if (/^(?:[a-z0-9-]+\.)?(?:zoom\.us|zoom\.com|zoom-x\.de)$/.test(host)
        && /^\/(?:(?:j|wc(?:\/join)?)\/\d{9,11}(?:\/join)?|my\/[\w.-]{1,128})$/.test(path)
        && ![...link.searchParams.keys()].some(k => /^(?:zak|tk|start)$/i.test(k)) && keep("pwd")) {
      return { platform: "zoom", url: clean.href };
    }
    if (host === "teams.microsoft.com" || host === "teams.cloud.microsoft") {
      if (/^\/meet\/\d{6,20}$/.test(path) && keep("p")) return { platform: "teams", url: clean.href };
      if (/^\/l\/meetup-join\/19:[\w=+.-]{1,1024}@thread\.(?:v2|skype|tacv2)\/\d+$/i.test(decodeURIComponent(path))) {
        const context = link.searchParams.get("context");
        if (context) {
          const parsed = JSON.parse(context);
          const ids: Record<string, string> = {};
          for (const key of ["Tid", "Oid"]) {
            if (typeof parsed?.[key] === "string" && /^[\da-f-]{36}$/i.test(parsed[key])) ids[key] = parsed[key];
          }
          if (Object.keys(ids).length) clean.searchParams.set("context", JSON.stringify(ids));
        }
        return { platform: "teams", url: clean.href };
      }
    }
  } catch { /* A paste may contain an incomplete URL. */ }
  return null;
}

export const liveStates = ["requesting", "uncertain", "joining", "waiting", "admitted", "denied", "capturing", "leaving", "processing"] as const;
export const participantStates = [...liveStates, "saved", "preserved", "empty", "too_long", "failed"] as const;
export type ParticipantState = typeof participantStates[number];
export function isLive(state?: ParticipantState | null) {
  return liveStates.some(value => value === state);
}
export interface CallParticipant {
  id: string;
  platform: MeetingPlatform;
  state: ParticipantState;
}
export type MeetingAction = { ticket: string } & (
  | { kind: "join"; url: string; language: CaptionLanguage }
  | { kind: "leave" | "check"; bot: string | null }
);
