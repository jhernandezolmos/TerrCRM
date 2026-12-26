import {
  defineCommand,
  hashBearerToken,
  newBearerToken,
  TerrError,
  TokenBucketLimiter,
  type CommandContext,
  type CommandDefinition,
} from "@terr/core";
import { z } from "zod";
import { connectionCommands } from "./connections.js";
import { deny, human, item, missing, source, stale, type Version } from "./commands.js";
import { inspect, invalid, kit, reader } from "./manifest.js";
import { contextInput, frameContext, type FrameContext } from "./placements.js";
import { storageCommands } from "./storage.js";

type Ticket = {
  tenant: string;
  viewer: string;
  id: string;
  number: number;
  preview: boolean;
  location: z.infer<typeof contextInput>;
  expires: number;
};
export type Checked = { ticket: Ticket; v: Version; context: FrameContext };
export type Check = (ctx: CommandContext, handle: string) => Promise<Checked>;
const token = z.string().min(32).max(100);
const call = z.object({ handle: token, command: z.string().min(1).max(80), input: z.record(z.string(), z.unknown()) }).strict();
const fingerprint = (t: string) => hashBearerToken(t).toString("hex");
function tooMany(): never {
  throw new TerrError("rate_limited", "Too many requests. Wait a moment and try again.");
}
function checkRecord(c: FrameContext, command: string, i: Record<string, unknown>) {
  if (i.deleted || i.owner_id !== undefined || i.team_id !== undefined)
    deny("Ownership and deleted records are unavailable in Pages.");
  if (command.endsWith(".list") && Object.keys(i).some((k) => !["object", "limit", "after", "deleted"].includes(k))) deny();
  if (!c.object || (!c.recordId && !c.selectedIds)) return;
  const ids = c.recordId ? [c.recordId] : c.selectedIds!;
  const matches = (object: unknown, id: unknown) => object === c.object && typeof id === "string" && ids.includes(id);
  const target = command.startsWith("record.") ? i.object : command.split(".")[0];
  if ((command === reader(c.object, "get") || command.endsWith(".update")) && matches(target, i.id)) {
    if (command.endsWith(".update") && Object.keys(i).some((k) => k !== "id" && (k.endsWith("_id") || k === "links"))) deny();
    return;
  }
  if (command.endsWith(".for_record") && matches(i.object_type, i.record_id)) return;
  if (
    ["activity.create", "task.create"].includes(command) &&
    Array.isArray(i.links) &&
    i.links.length === 1 &&
    matches(i.links[0]?.object_type, i.links[0]?.record_id)
  )
    return;
  if (c.object === "account" && command === "deal.create" && matches("account", i.account_id)) return;
  deny("This item can only work with its current record or selection.");
}

/** In this single-API deployment a restart also invalidates all frames. Keep only
 * random-token digests and context ids here. No HTML, credentials or CRM values. */
export function runtimeCommands(now: () => number = () => Date.now()): CommandDefinition[] {
  const tickets = new Map<string, Ticket>();
  const frames = new Map<string, Ticket>();
  const limiter = new TokenBucketLimiter({ now, perMinute: 120, burst: 30 });
  const put = (map: Map<string, Ticket>, ticket: Ticket) => {
    for (const [k, v] of map) {
      if (v.expires > now()) break;
      map.delete(k);
    }
    if (map.size >= 10000) tooMany();
    const raw = newBearerToken("frame_");
    map.set(fingerprint(raw), ticket);
    return raw;
  };
  function load(ctx: CommandContext, map: Map<string, Ticket>, raw: string) {
    const key = fingerprint(raw);
    const t = map.get(key);
    if (!t || t.expires <= now() || t.tenant !== ctx.actor.tenantId || t.viewer !== ctx.actor.userId) {
      deny("This view has expired. Refresh the page to reconnect.");
    }
    if (map === tickets) map.delete(key);
    return t;
  }
  async function check(ctx: CommandContext, t: Ticket): Promise<Checked> {
    const p = await item(ctx.db, t.id);
    if (t.preview ? !p.manager : p.status !== "published" || p.live !== t.number) stale();
    const v = await source(ctx.db, t.id, t.number);
    return { ticket: t, v, context: await frameContext(ctx.db, p, v.manifest, t.location, t.preview) };
  }
  const active: Check = async (ctx, handle) => {
    const t = load(ctx, frames, handle);
    if (!limiter.take([t.tenant, t.viewer, t.id].join(":")).allowed) tooMany();
    return check(ctx, t);
  };
  async function run(ctx: CommandContext, i: z.infer<typeof call>, summary?: string) {
    const { v, ticket: t, context } = await active(ctx, i.handle);
    const { command, input } = i;
    if (Buffer.byteLength(JSON.stringify(input)) > 65536) invalid("Command arguments must fit in 64 KiB.");
    const write = summary !== undefined;
    if (write && t.preview) deny("Preview is read-only.");
    const permission = write ? "writes" : "reads";
    if (!v.manifest[permission].includes(command) || !kit[permission].includes(command))
      deny("This command is not in the reviewed permissions.");
    checkRecord(context, command, input);
    if (!ctx.pageCall) deny();
    const options = write
      ? {
          summary: `Page · ${command} · ${summary}`.slice(0, 200),
          ...(command.endsWith(".update") && typeof input.id === "string" ? { targetId: input.id } : {}),
        }
      : {};
    const out = await ctx.pageCall(t.id, command, input, options);
    if (Buffer.byteLength(JSON.stringify(out)) > 1024 * 1024) invalid("This result is too large. Request fewer records.");
    if (write) return out;
    if (out.status !== "executed") deny();
    return out.result;
  }
  return [
    defineCommand({
      ...human,
      name: "page.prepare",
      input: contextInput.extend({ id: z.uuid(), preview: z.boolean().default(false), number: z.int().positive().optional() }),
      handler: async (ctx, i) => {
        const { id, number, preview, ...location } = i;
        const p = await item(ctx.db, id);
        if (!ctx.actor.userId || (preview ? !p.manager : p.status !== "published" || (number && p.live !== number))) missing();
        const n = preview ? (number ?? p.latest) : p.live;
        if (!n) missing();
        const expires = now() + 60000;
        const t = { tenant: ctx.actor.tenantId, viewer: ctx.actor.userId, id, number: n, preview, location, expires };
        await check(ctx, t);
        return { token: put(tickets, t), expires, number: n };
      },
    }),
    defineCommand({
      ...human,
      name: "page.render",
      input: z.object({ token }).strict(),
      handler: async (ctx, i) => {
        const t = load(ctx, tickets, i.token);
        const { v, context } = await check(ctx, t);
        const viewer = (
          await ctx.db.query<{ display_name: string; timezone: string | null; locale: string | null }>(
            "select display_name,timezone,locale from users where id=app.user_id()",
          )
        ).rows[0];
        if (!viewer) missing();
        const { tree } = inspect(v.html, context.kind, v.manifest);
        const expires = now() + 30 * 60 * 1000;
        return {
          handle: put(frames, { ...t, expires }),
          expires,
          tree,
          manifest: v.manifest,
          number: t.number,
          preview: t.preview,
          context,
          viewer: {
            displayName: viewer.display_name,
            locale: viewer.locale ?? ctx.actor.tenantLocale ?? "en",
            timezone: viewer.timezone ?? "UTC",
          },
        };
      },
    }),
    defineCommand({ ...human, name: "page.query", input: call, handler: (ctx, i) => run(ctx, i) }),
    defineCommand({
      ...human,
      name: "page.run",
      kind: "update",
      event: "page.command_requested",
      input: call.extend({
        summary: z
          .string()
          .trim()
          .min(1)
          .max(160)
          .regex(/^[^\r\n\0]+$/),
        confirmed: z.literal(true),
      }),
      auditInput: (i) => ({ command: i.command }),
      auditResult: () => ({}),
      eventPayload: () => ({}),
      handler: (ctx, i) => run(ctx, i, i.summary),
    }),
    ...storageCommands(active),
    ...connectionCommands(active),
  ];
}
