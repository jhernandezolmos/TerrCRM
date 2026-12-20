import { defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { mapDbError } from "../records.js";
import { deny, human } from "./commands.js";
import { pageLibrary } from "./library.js";
import { invalid, scope } from "./manifest.js";
import type { Check } from "./runtime.js";

const address = z
  .object({ handle: z.string().min(32).max(100), scope, key: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/) })
  .strict();
const find = `page_id=$1 and scope=$2 and user_id is not distinct from $3::uuid
  and object_type is not distinct from $4::text and record_id is not distinct from $5::uuid and key=$6`;
function conflict(): never {
  throw new TerrError("conflict", "Saved data changed. Read the current version and try again.");
}
export function storageCommands(check: Check): CommandDefinition[] {
  async function location(ctx: CommandContext, i: z.infer<typeof address>) {
    const { v, ticket: t, context: c } = await check(ctx, i.handle);
    if (t.preview || !v.manifest.storage[i.scope]) deny("Storage is unavailable for this version or preview.");
    const record = i.scope === "record";
    if (record && !c.recordId) deny("Record storage requires a record placement.");
    return [t.id, i.scope, i.scope === "user" ? t.viewer : null, record ? c.object : null, record ? c.recordId : null, i.key];
  }
  return [
    defineCommand({
      ...human,
      name: "page.storage_get",
      input: address,
      handler: async (ctx, i) => {
        const args = await location(ctx, i);
        return (await ctx.db.query(`select value,version from page_data where ${find}`, args)).rows[0] ?? null;
      },
    }),
    defineCommand({
      ...human,
      name: "page.storage_set",
      kind: "update",
      event: "page.data_saved",
      input: address.extend({ value: z.unknown(), version: z.int().nonnegative(), confirmed: z.literal(true) }),
      auditInput: (i) => ({ scope: i.scope, version: i.version }),
      handler: async (ctx, i) => {
        const args = await location(ctx, i);
        const encoded = JSON.stringify(i.value);
        if (!encoded || Buffer.byteLength(encoded) > 65536) invalid("Use a JSON value of up to 64 KiB.");
        if (
          i.scope === "record" &&
          !(await ctx.db.query("select 1 where app.record_editable($1,$2)", [args[3], args[4]])).rows.length
        )
          deny("Edit access to the record is required.");
        try {
          const { rows } =
            i.version === 0
              ? await ctx.db.query<{ version: number }>(
                  `insert into page_data
            (page_id,scope,user_id,object_type,record_id,key,tenant_id,id,value,updated_by)
            values ($1,$2,$3,$4,$5,$6,app.tenant_id(),$7,$8::jsonb,app.user_id()) returning version`,
                  [...args, uuidv7(), encoded],
                )
              : await ctx.db.query<{ version: number }>(
                  `update page_data set value=$7::jsonb,version=version+1,updated_by=app.user_id(),updated_at=now()
              where ${find} and version=$8 returning version`,
                  [...args, encoded, i.version],
                );
          if (!rows[0]) conflict();
          return { page_id: args[0], scope: i.scope, version: rows[0].version };
        } catch (e) {
          const code = (e as { code?: string }).code;
          if (code === "23505") conflict();
          if (code === "23514") invalid("A stored value can use 64 KiB and each item can store 5 MiB.");
          mapDbError(e, "page storage");
        }
      },
    }),
    defineCommand({
      ...human,
      name: "page.personal_export",
      authorizedInHandler: true,
      input: z.object({}).strict(),
      auditRead: true,
      auditResult: (r: { items: unknown[] }) => ({ count: r.items.length }),
      handler: async ({ db }) => ({
        library: await pageLibrary(db),
        items: (
          await db.query(
            "select page_id,key,value,version,updated_at from page_data where scope='user' and user_id=app.user_id() order by page_id,key",
          )
        ).rows,
      }),
    }),
    defineCommand({
      ...human,
      name: "page.personal_erase",
      kind: "delete",
      authorizedInHandler: true,
      event: "page.preferences_cleared",
      input: z.object({ confirm: z.literal(true) }).strict(),
      handler: async ({ db }) => {
        // Keep the new version so another tab cannot restore cleared preferences with a stale edit.
        await db.query("update page_libraries set settings=$1,version=version+1,updated_at=now() where id=app.user_id()",
          [JSON.stringify({ favorites: [], folders: [] })]);
        return { count: (await db.query("delete from page_data where scope='user' and user_id=app.user_id() returning id")).rows.length };
      },
    }),
    defineCommand({
      ...human,
      name: "page.shared_data",
      rbacAction: "admin",
      input: z.object({ id: z.uuid() }).strict(),
      auditRead: true,
      auditResult: (r: { items: unknown[] }) => ({ count: r.items.length }),
      handler: async ({ db }, i) => ({
        items: (
          await db.query("select key,value,version,updated_at from page_data where scope='page' and page_id=$1 order by key", [
            i.id,
          ])
        ).rows,
      }),
    }),
    defineCommand({
      ...human,
      name: "page.clear_shared",
      kind: "delete",
      rbacAction: "admin",
      event: "page.shared_data_cleared",
      input: z.object({ id: z.uuid(), confirm: z.literal(true) }).strict(),
      handler: async ({ db }, i) => ({
        id: i.id,
        count: (await db.query("delete from page_data where page_id=$1 and scope='page' returning id", [i.id])).rows.length,
      }),
    }),
  ];
}
