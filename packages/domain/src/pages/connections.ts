/** Outside data for apps (D50). An administrator lists the exact GET requests a service accepts. An app names one and fills
 * in its typed values. Only the API route can open a request, through `services.openAppRequest`, so the address and key
 * never reach page code, a command result, the audit log or an event. */
import { can, defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { base, deny, human } from "./commands.js";
import { invalid, type Manifest } from "./manifest.js";
import type { Check } from "./runtime.js";

/** What a value may look like on its way out. Free text is the only type that could carry a sentence. */
const valueTypes = {
  id: /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/,
  number: /^-?\d{1,15}(\.\d{1,6})?$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  text: /^[^\p{Cc}]{1,100}$/u,
};
const blank = /\{([a-z][a-z0-9_]{0,40})\}/g;
const request = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
    path: z.string().max(500).regex(/^\/(?:[A-Za-z0-9_.~%/?&=,:+-]|\{[a-z][a-z0-9_]{0,40}\})*$/),
    values: z.record(z.string(), z.enum(["id", "number", "date", "text"])).default({}),
  })
  .strict();
type Request = z.infer<typeof request>;
type Row = {
  id: string; tenant_id: string; api_name: string; label: string; base_url: string; auth: "none" | "bearer" | "header"; header_name: string | null;
  key_enc: string | null; requests: Request[]; preview: boolean; enabled: boolean; version: number;
};
const names = (path: string) => [...new Set([...path.matchAll(blank)].map((m) => m[1]!))];
const seal = (tenant: string, id: string) => `terr/app/${tenant}/${id}`;
const conflict = (): never => {
  throw new TerrError("conflict", "This connection changed while you were editing it. Reload and try again.");
};
/** Headers that would change where a request goes or how it is framed. */
const reserved = /^(host|cookie|connection|content-.*|transfer-encoding|upgrade|te|trailer|expect|proxy-.*|forwarded|x-forwarded-.*|user-agent)$/i;

function address(raw: string, privateOrigins: readonly string[]) {
  if (!URL.canParse(raw)) invalid("Enter the full address, such as https://api.example.com/v1.");
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash) invalid("The address can’t contain a sign-in, a query or a fragment.");
  if (url.protocol !== "https:" && !privateOrigins.includes(url.origin)) invalid("Use an https address. The operator has to allow a private one.");
  return url.href.replace(/\/+$/, "");
}
/** Fills in a request. Every value is checked against its type and encoded, so it can't add a path or a parameter. */
export function buildUrl(baseUrl: string, { path, values }: Request, input: Record<string, unknown>) {
  const expected = names(path);
  const extra = Object.keys(input).find((k) => !expected.includes(k));
  if (extra) invalid(`This request has no value called “${extra.slice(0, 40)}”.`);
  const filled = path.replace(blank, (_, name: string) => {
    const value = input[name];
    const text = typeof value === "number" || typeof value === "string" ? String(value) : "";
    if (!valueTypes[values[name] ?? "id"].test(text) || /^\.+$/.test(text)) invalid(`Enter a valid ${values[name] ?? "id"} for “${name}”.`);
    return encodeURIComponent(text);
  });
  const url = new URL(baseUrl + filled);
  const root = new URL(baseUrl);
  if (url.origin !== root.origin || !(url.pathname + "/").startsWith(root.pathname.replace(/\/?$/, "/"))) invalid("This request leaves its connection.");
  return url.href;
}
const find = async (db: Queryable, where: string, value: string) =>
  (await db.query<Row>(`select id,tenant_id,api_name,label,base_url,auth,header_name,key_enc,requests,preview,enabled,version from app_connections where ${where}`, [value])).rows[0];
function open(ctx: CommandContext, row: Row, name: string, input: Record<string, unknown>) {
  if (!ctx.services?.openAppRequest) deny("Use the app to make this request.");
  const wanted = row.requests.find((r) => r.name === name);
  if (!wanted) invalid("This request is not set up.");
  const key = row.key_enc === null ? undefined : ctx.services.openInbound?.(row.key_enc, seal(row.tenant_id, row.id));
  if (row.key_enc !== null && key === undefined) invalid("The connection’s key can’t be read. Ask an administrator to enter it again.");
  const url = buildUrl(row.base_url, wanted, input);
  ctx.services.openAppRequest({ url, headers: key === undefined ? {} : row.auth === "bearer" ? { authorization: `Bearer ${key}` } : { [row.header_name!]: key } });
  return { opened: true };
}
const values = z.record(z.string(), z.unknown());

/** Before review and publishing: everything an app asks for has to exist. */
export async function checkConnections(db: Queryable, m: Manifest) {
  for (const item of m.connections ?? []) {
    const [connection, name] = item.split(".") as [string, string];
    const row = await find(db, "api_name=$1", connection);
    if (!row?.enabled || !row.requests.some((r) => r.name === name)) invalid(`The connection “${item}” is not available. Ask an administrator to add it or turn it on.`);
  }
}
export function connectionCommands(check: Check): CommandDefinition[] {
  const admin = { ...base, rbacAction: "admin", humanOnly: true } as const;
  return [
    defineCommand({
      ...human,
      name: "app_connection.list",
      input: z.object({}).strict(),
      handler: async ({ db, actor, services }) => {
        const full = can(actor, "page", "admin") === "all";
        const { rows } = await db.query<Row>("select id,api_name,label,base_url,auth,header_name,requests,preview,enabled,version from app_connections order by label,id");
        return {
          available: !!services?.sealInbound,
          admin: full,
          // Authors and reviewers see where data goes. Paths and settings stay with administrators.
          items: rows.filter((r) => full || r.enabled).map(({ base_url, auth, header_name, requests, ...r }) => ({
            ...r,
            host: new URL(base_url).host,
            requests: requests.map(({ path, ...q }) => (full ? { ...q, path } : q)),
            ...(full ? { base_url, auth, header_name } : {}),
          })),
        };
      },
    }),
    defineCommand({
      ...admin,
      name: "app_connection.save",
      kind: "update",
      event: "app_connection.saved",
      input: z
        .object({
          id: z.uuid().optional(),
          version: z.int().nonnegative(),
          api_name: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
          label: z.string().trim().min(1).max(120),
          base_url: z.string().trim().max(500),
          auth: z.enum(["none", "bearer", "header"]),
          header_name: z.string().regex(/^[A-Za-z0-9-]{1,60}$/).optional(),
          key: z.string().min(1).max(4000).regex(/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/).optional(),
          requests: z.array(request).min(1).max(50),
          preview: z.boolean(),
          enabled: z.boolean(),
        })
        .strict(),
      auditInput: (i) => ({
        id: i.id, api_name: i.api_name, host: URL.canParse(i.base_url) ? new URL(i.base_url).host : null, auth: i.auth, key_changed: i.key !== undefined,
        requests: i.requests.map((r) => r.name), preview: i.preview, enabled: i.enabled,
      }),
      handler: async (ctx, i) => {
        const url = address(i.base_url, ctx.services?.appPrivateOrigins ?? []);
        if (new Set(i.requests.map((r) => r.name)).size !== i.requests.length) invalid("Give each request its own name.");
        const requests = i.requests.map((r) => {
          const all = names(r.path);
          if (all.some((n) => !(n in r.values)) || Object.keys(r.values).some((n) => !all.includes(n))) invalid(`Choose a type for each {value} in “${r.name}”.`);
          buildUrl(url, r, Object.fromEntries(all.map((n) => [n, { id: "a", number: "1", date: "2026-01-01", text: "a" }[r.values[n]!]])));
          return r;
        });
        if (i.auth === "header" && (!i.header_name || reserved.test(i.header_name))) invalid("Enter the name of the header that carries the key, such as X-Api-Key.");
        const row = i.id ? await find(ctx.db, "id=$1", i.id) : undefined;
        if ((row?.version ?? 0) !== i.version || (i.id && !row)) conflict();
        const id = row?.id ?? uuidv7();
        let key = i.auth === "none" ? null : (row?.key_enc ?? null);
        if (i.auth !== "none") {
          if (i.key !== undefined) {
            if (!ctx.services?.sealInbound) invalid("The server has no key to protect credentials with. Ask the operator to set TERR_INTEGRATION_KEY.");
            key = ctx.services.sealInbound(i.key, seal(ctx.actor.tenantId, id));
          } else if (!key) invalid("Enter the key for this service.");
          // A saved key only ever goes to the host it was entered for.
          else if (new URL(row!.base_url).origin !== new URL(url).origin) invalid("Enter the key again for the new address.");
        }
        const args = [id, i.api_name, i.label, url, i.auth, i.auth === "header" ? i.header_name : null, key, JSON.stringify(requests), i.preview, i.enabled];
        try {
          const { rows } = row
            ? await ctx.db.query<{ id: string; version: number }>(
                `update app_connections set api_name=$2,label=$3,base_url=$4,auth=$5,header_name=$6,key_enc=$7,requests=$8::jsonb,preview=$9,enabled=$10,
                  version=version+1,updated_at=now(),updated_by=app.user_id() where id=$1 and version=$11 returning id,version`, [...args, i.version])
            : await ctx.db.query<{ id: string; version: number }>(
                `insert into app_connections(tenant_id,id,api_name,label,base_url,auth,header_name,key_enc,requests,preview,enabled,updated_by)
                  values(app.tenant_id(),$1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,app.user_id()) returning id,version`, args);
          return rows[0] ?? conflict();
        } catch (e) {
          if ((e as { code?: string }).code === "23505") invalid("Another connection already uses this name.");
          throw e;
        }
      },
    }),
    defineCommand({
      ...admin,
      name: "app_connection.remove",
      kind: "delete",
      event: "app_connection.removed",
      input: z.object({ id: z.uuid(), version: z.int().positive() }).strict(),
      handler: async ({ db }, i) => {
        const { rows } = await db.query("delete from app_connections where id=$1 and version=$2 returning id", [i.id, i.version]);
        return rows.length ? { removed: true } : conflict();
      },
    }),
    // The two steps below only work inside the API's app route.
    defineCommand({
      ...admin,
      name: "app_connection.test",
      kind: "read",
      auditRead: true,
      input: z.object({ id: z.uuid(), request: z.string().max(41), values }).strict(),
      auditInput: (i) => ({ id: i.id, request: i.request }),
      handler: async (ctx, i) => {
        const row = await find(ctx.db, "id=$1", i.id);
        if (!row) throw new TerrError("not_found", "This connection is no longer available.");
        return open(ctx, row, i.request, i.values);
      },
    }),
    defineCommand({
      ...human,
      name: "page.external",
      auditRead: true,
      input: z.object({ handle: z.string().min(32).max(100), name: z.string().max(83), values }).strict(),
      auditInput: (i) => ({ name: i.name }),
      handler: async (ctx, i) => {
        const { v, ticket } = await check(ctx, i.handle);
        if (!(v.manifest.connections ?? []).includes(i.name)) deny("This connection is not in the reviewed permissions.");
        const [connection, name] = i.name.split(".") as [string, string];
        const row = await find(ctx.db, "api_name=$1", connection);
        if (!row?.enabled) invalid("This connection is turned off.");
        // An unreviewed draft would otherwise reach the service with whatever its author wrote.
        if (ticket.preview && !row.preview && !can(ctx.actor, "page", "approve")) invalid("Outside data is available after approval. An administrator can allow it in previews.");
        return open(ctx, row, name, i.values);
      },
    }),
  ];
}
