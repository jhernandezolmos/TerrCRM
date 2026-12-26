import { checkConnections } from "./connections.js";
import { can, defineCommand, TerrError, uuidv7, type CommandContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { mapDbError } from "../records.js";
import {
  digest,
  html,
  inspect,
  invalid,
  kind,
  kit,
  manifest,
  slug,
  title,
  validate,
  type Manifest,
  type PageKind,
} from "./manifest.js";

export const base = { objectType: "page", defaultPolicy: "auto" } as const;
export const read = { ...base, kind: "read", rbacAction: "read" } as const;
export const human = { ...read, humanOnly: true } as const;
export const approve = { ...base, kind: "update", rbacAction: "approve", humanOnly: true } as const;
export const ref = z.object({ id: z.uuid(), version: z.int().positive() }).strict();
const note = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\r\n\0]+$/);
const draft = z.object({ title, html, manifest, change_note: note.optional() }).strict();
const original = draft.extend({ kind, slug });
const replacement = draft
  .partial()
  .extend(ref.shape)
  .refine((i) => i.html !== undefined || i.title !== undefined || i.manifest !== undefined, "Nothing to save.");
export type Page = {
  id: string;
  kind: PageKind;
  slug: string;
  owner_id: string;
  version: number;
  latest: number;
  live: number | null;
  released: number[];
  status: "draft" | "published" | "disabled";
  manager: boolean;
  audience: "people" | "everyone";
  submitted: number | null;
  review_note: string | null;
};
export type Version = {
  number: number;
  title: string;
  html: string;
  manifest: Manifest;
  sha256: string;
  summary: string;
  size_bytes: number;
};
export function missing(): never {
  throw new TerrError("not_found", "Page unavailable or not shared with you.");
}
export function deny(message = "This action is unavailable here."): never {
  throw new TerrError("forbidden", message);
}
export function stale(): never {
  throw new TerrError("conflict", "This item changed. Reload the latest version and review it again.");
}
export async function item(db: Queryable, id: string, version?: number) {
  const p = (
    await db.query<Page>(
      `select id,kind,slug,owner_id,version,latest,live,released,status,audience,submitted,review_note,app.page_manager(owner_id) manager
    from pages where id=$1 and deleted_at is null${version ? " for update" : ""}`,
      [id],
    )
  ).rows[0];
  if (!p) missing();
  if (version && !p.manager) deny();
  if (version && p.version !== version) stale();
  return p;
}
export async function source(db: Queryable, id: string, number: number | null) {
  if (!number) missing();
  const v = (
    await db.query<Version>(
      `select number,title,html,manifest,sha256,summary,size_bytes from page_versions where page_id=$1 and number=$2`,
      [id, number],
    )
  ).rows[0];
  if (!v) missing();
  v.manifest = manifest.parse(v.manifest);
  if (digest(v.title, v.html, v.manifest) !== v.sha256)
    throw new TerrError("conflict", "The stored version could not be verified.");
  return v;
}

async function save({ db, actor }: CommandContext, data: z.infer<typeof original> | z.infer<typeof replacement>) {
  const old = "id" in data ? await item(db, data.id, data.version) : null;
  const previous = old ? await source(db, old.id, old.latest) : null;
  const m = data.manifest ?? previous!.manifest;
  const name = data.title ?? previous!.title;
  const contents = data.html ?? previous!.html;
  const type = "kind" in data ? data.kind : old!.kind;
  const { size } = await validate(db, contents, type, m);
  const id = old?.id ?? uuidv7();
  const number = (old?.latest ?? 0) + 1;
  const hash = digest(name, contents, m);
  const version = (old?.version ?? 0) + 1;
  if (previous?.sha256 === hash) invalid("Nothing changed since the last version.");
  try {
    if ("slug" in data) {
      // A person approving an agent's draft must not silently acquire the author's page.
      let owner = actor.userId;
      if (actor.proposalId) {
        const requested = (
          await db.query<{ principal_id: string }>(
            "select principal_id from agent_proposals where id=$1 and command='page.create_draft'",
            [actor.proposalId],
          )
        ).rows[0];
        if (!requested) deny();
        owner = requested.principal_id;
      }
      await db.query(
        `insert into pages(tenant_id,id,kind,slug,owner_id,updated_by) values(app.tenant_id(),$1,$2,$3,$4,app.user_id())`,
        [id, type, data.slug, owner],
      );
    } else {
      const updated = await db.query(
        `update pages set latest=$2,submitted=null,submitted_at=null,version=version+1,updated_by=app.user_id(),updated_at=now() where id=$1 returning id`,
        [id, number],
      );
      if (!updated.rows.length) deny();
    }
    await db.query(
      `insert into page_versions(tenant_id,id,page_id,number,title,html,manifest,sha256,size_bytes,summary,created_by,client_id,agent_id)
      values(app.tenant_id(),$1,$2,$3,$4,$5,$6,$7,$8,$9,app.user_id(),$10,$11)`,
      [
        uuidv7(),
        id,
        number,
        name,
        contents,
        m,
        hash,
        size,
        data.change_note ?? (old ? "Updated draft" : "First draft"),
        actor.clientId ?? null,
        actor.agentId ?? null,
      ],
    );
    if (number > 50) {
      await db.query(
        `delete from page_versions where page_id=$1 and number in
        (select number from page_versions where page_id=$1 order by (number is not distinct from $2) desc,number desc offset 50)`,
        [id, old?.live ?? null],
      );
    }
    return { id, number, version, sha256: hash, size_bytes: size };
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new TerrError("conflict", "That address is in use. Choose another.");
    if ((e as { code?: string }).code === "23514") invalid("This workspace has reached its Pages limit.");
    mapDbError(e, "page");
  }
}

const decision = ref.extend({
  number: z.int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  reviewed: z.literal(true),
});
function release(rollback: boolean) {
  return defineCommand({
    ...approve,
    name: rollback ? "page.rollback" : "page.publish",
    event: rollback ? "page.rolled_back" : "page.published",
    input: decision,
    handler: async ({ db }, i) => {
      const p = await item(db, i.id, i.version);
      if (rollback ? !p.released.includes(i.number) : p.latest !== i.number) stale();
      const v = await source(db, i.id, i.number);
      if (i.sha256 !== v.sha256) stale();
      await validate(db, v.html, p.kind, v.manifest);
      await checkConnections(db, v.manifest);
      const incompatible = await db.query(
        `select id from page_placements where page_id=$1 and
        (not(slot=any($2::text[])) or (object_type is not null and not (object_type=any($3::text[]))))`,
        [i.id, v.manifest.slots, v.manifest.objects],
      );
      if (incompatible.rows.length) invalid("Remove placements that this version no longer supports first.");
      const changed = await db.query(
        `update pages set live=$2,status='published',submitted=null,submitted_at=null,review_note=null,
        released=array(select number from page_versions where page_id=$1 and (number=$2 or number=any($3::int[]))),
        version=version+1,updated_at=now(),updated_by=app.user_id() where id=$1 returning id`,
        [p.id, v.number, p.released],
      );
      if (!changed.rows.length) deny();
      return { id: p.id, version: p.version + 1, live: v.number, sha256: v.sha256 };
    },
  });
}

function retire(remove: boolean) {
  return defineCommand({
    ...approve,
    name: remove ? "page.delete" : "page.disable",
    event: remove ? "page.deleted" : "page.disabled",
    kind: remove ? "delete" : "update",
    rbacAction: remove ? "delete" : "approve",
    input: ref,
    handler: async ({ db }, i) => {
      const p = await item(db, i.id, i.version);
      if (!remove && p.status !== "published") invalid("Only a live item can be disabled.");
      const changed = await db.query(
        `update pages set ${remove ? "deleted_at=now()" : "status='disabled'"},
        version=version+1,updated_at=now(),updated_by=app.user_id() where id=$1 returning id`,
        [i.id],
      );
      if (!changed.rows.length) deny();
      return { id: i.id, version: p.version + 1 };
    },
  });
}
const owns = { ...base, kind: "update", rbacAction: "update", humanOnly: true } as const;
function reviewCommands(): CommandDefinition[] {
  const apply = async (db: Queryable, p: Page, set: string, values: unknown[] = []) => {
    const { rows } = await db.query(
      `update pages set ${set},version=version+1,updated_at=now(),updated_by=app.user_id() where id=$1 returning id`,
      [p.id, ...values],
    );
    if (!rows.length) deny();
    return { id: p.id, version: p.version + 1 };
  };
  return [
    defineCommand({
      ...owns,
      name: "page.submit",
      event: "page.submitted",
      input: ref.extend({ number: z.int().positive() }),
      handler: async ({ db }, i) => {
        const p = await item(db, i.id, i.version);
        if (p.latest !== i.number) stale();
        if (p.status === "published" && p.live === i.number) invalid("This version is already live.");
        const v = await source(db, p.id, i.number);
        await validate(db, v.html, p.kind, v.manifest);
        await checkConnections(db, v.manifest);
        return apply(db, p, "submitted=latest,submitted_at=now(),review_note=null");
      },
    }),
    defineCommand({
      ...owns,
      name: "page.withdraw",
      event: "page.withdrawn",
      input: ref,
      handler: async ({ db }, i) => {
        const p = await item(db, i.id, i.version);
        if (!p.submitted) stale();
        return apply(db, p, "submitted=null,submitted_at=null");
      },
    }),
    defineCommand({
      ...approve,
      name: "page.send_back",
      event: "page.sent_back",
      input: ref.extend({ note: z.string().trim().min(1).max(500) }),
      auditInput: (i) => ({ id: i.id, version: i.version }),
      handler: async ({ db }, i) => {
        const p = await item(db, i.id, i.version);
        if (!p.submitted) stale();
        return apply(db, p, "submitted=null,submitted_at=null,review_note=$2", [i.note]);
      },
    }),
    defineCommand({
      ...approve,
      name: "page.set_audience",
      event: "page.audience_changed",
      input: ref.extend({ audience: z.enum(["people", "everyone"]) }),
      handler: async ({ db, actor }, i) => {
        if (!can(actor, "page", "share")) deny();
        return apply(db, await item(db, i.id, i.version), "audience=$2", [i.audience]);
      },
    }),
  ];
}
export function pageCommands(): CommandDefinition[] {
  return [
    defineCommand({ ...read, name: "page.describe_kit", input: z.object({}).strict(), handler: async () => kit }),
    defineCommand({
      ...read,
      name: "page.validate",
      input: z.object({ kind, html, manifest: z.unknown() }).strict(),
      handler: async ({ db }, i) => {
        const parsed = manifest.safeParse(i.manifest);
        if (!parsed.success)
          return { valid: false, errors: ["Check the manifest fields, command lists and storage settings."], warnings: [] };
        try {
          const { warnings, size } = await validate(db, i.html, i.kind, parsed.data);
          return { valid: true, errors: [], warnings, size_bytes: size };
        } catch (e) {
          if (e instanceof TerrError && e.code === "validation_failed")
            return { valid: false, errors: [e.message], warnings: [] };
          throw e;
        }
      },
    }),
    defineCommand({
      ...base,
      name: "page.create_draft",
      kind: "create",
      rbacAction: "create",
      event: "page.drafted",
      input: original,
      auditInput: (i) => ({ kind: i.kind }),
      handler: save,
    }),
    defineCommand({
      ...base,
      name: "page.update_draft",
      kind: "update",
      rbacAction: "update",
      event: "page.drafted",
      input: replacement,
      touchedFields: () => ["version"],
      auditInput: (i) => ({ id: i.id, version: i.version }),
      handler: save,
    }),
    defineCommand({
      ...read,
      name: "page.list",
      input: z.object({}).strict(),
      handler: async ({ db, actor }) => {
        const { rows } =
          await db.query(`select p.id,p.kind,p.slug,p.status,p.live,p.updated_at,p.audience,app.page_manager(p.owner_id) manager,
        p.owner_id=app.user_id() mine,(select display_name from users where id=p.owner_id) owner_name,
        case when app.page_manager(p.owner_id) then p.submitted end submitted,case when app.page_manager(p.owner_id) then p.submitted_at end submitted_at,
        case when app.page_manager(p.owner_id) then p.review_note end review_note,
        case when app.page_manager(p.owner_id) then p.version end as version,v.number,v.title,
        v.manifest->>'description' description,v.size_bytes,live.title live_title,live.manifest->>'description' live_description from pages p join page_versions v on v.page_id=p.id
        and v.number=case when app.page_manager(p.owner_id) then p.latest else p.live end
        left join page_versions live on live.page_id=p.id and live.number=p.live
        where p.deleted_at is null order by p.updated_at desc,p.id`);
        return {
          items: rows,
          permissions: Object.fromEntries(
            (["create", "update", "approve", "delete", "share", "admin"] as const).map((a) => [a, !!can(actor, "page", a)]),
          ),
        };
      },
    }),
    defineCommand({
      ...read,
      name: "page.get",
      input: z
        .object({
          id: z.uuid().optional(),
          slug: slug.optional(),
          number: z.int().positive().optional(),
          published: z.boolean().optional(),
        })
        .strict()
        .refine((i) => !!i.id !== !!i.slug, "Choose id or slug."),
      handler: async ({ db }, i) => {
        const id =
          i.id ??
          (await db.query<{ id: string }>("select id from pages where slug=$1 and deleted_at is null", [i.slug])).rows[0]?.id;
        if (!id) missing();
        const p = await item(db, id);
        if (i.published && p.status !== "published") missing();
        const v = await source(db, id, i.published ? p.live : (i.number ?? (p.manager ? p.latest : p.live)));
        const active = p.live && p.manager ? (p.live === v.number ? v : await source(db, p.id, p.live)) : null;
        const history = p.manager
          ? (
              await db.query(
                `select number,title,summary,size_bytes,sha256,created_at,
          number=any($2::int[]) as released,agent_id is not null or client_id is not null as assisted
          from page_versions where page_id=$1 order by number desc`,
                [p.id, p.released],
              )
            ).rows
          : [];
        return {
          id,
          kind: p.kind,
          slug: p.slug,
          status: p.status,
          manager: p.manager,
          live: p.live,
          version: p.manager ? p.version : null,
          latest: p.manager ? p.latest : p.live,
          audience: p.audience,
          submitted: p.manager ? p.submitted : null,
          review_note: p.manager ? p.review_note : null,
          ...v,
          history,
          published_manifest: active?.manifest ?? null,
          warnings: inspect(v.html, p.kind, v.manifest).warnings,
        };
      },
    }),
    ...reviewCommands(),
    release(false),
    release(true),
    retire(false),
    retire(true),
  ];
}
