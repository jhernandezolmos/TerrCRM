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
