import { defineCommand, TerrError, uuidv7, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { human } from "./commands.js";
import { invalid } from "./manifest.js";

type Folder = { id: string; name: string; items: string[] };
type Library = { version: number; favorites: string[]; folders: Folder[] };
type Stored = { version: number; settings: Omit<Library,"version"> };

const name = z.string().trim().min(1).max(64).refine(s => !s.includes("\0"));
const ids = z.array(z.uuid()).min(1).max(200);
const change = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("favorite"), id: z.uuid(), on: z.boolean() }).strict(),
  z.object({ kind: z.literal("create_folder"), name, items: ids.optional() }).strict(),
  z.object({ kind: z.literal("rename_folder"), folder: z.uuid(), name }).strict(),
  z.object({ kind: z.literal("remove_folder"), folder: z.uuid() }).strict(),
  z.object({ kind: z.literal("move"), folder: z.uuid().nullable(), items: ids }).strict(),
]);

function conflict(): never {
  throw new TerrError("conflict", "Your library has changed. Check the current folders and try again.");
}

// Folder membership never grants access. Derive visibility through the same forced RLS as page.list
// on every read, export and write, including after a page is disabled, unshared or deleted.
export async function pageLibrary(db: Queryable, requested: string[] = []): Promise<Library> {
  const { rows } = await db.query<Stored>("select settings,version from page_libraries where id=app.user_id()");
  const { version, settings } = rows[0] ?? { version: 0, settings: { favorites: [], folders: [] } };
  const all = [...new Set([...requested, ...settings.favorites, ...settings.folders.flatMap(f => f.items)])];
  if (!all.length) return { version, ...settings };
  const result = await db.query<{ id: string }>("select id from pages where deleted_at is null and id=any($1::uuid[])", [all]);
  const visible = new Set(result.rows.map(row => row.id));
  if (requested.some(id => !visible.has(id))) throw new TerrError("not_found", "An item is unavailable.");
  return {
    version,
    favorites: settings.favorites.filter(id => visible.has(id)),
    folders: settings.folders.map(f => ({ ...f, items: f.items.filter(id => visible.has(id)) })),
  };
}

function edit(library: Library, op: z.infer<typeof change>, items: string[]) {
  const { folders } = library;
  if (op.kind === "favorite") {
    library.favorites = library.favorites.filter(id => id !== op.id);
    if (op.on) library.favorites.push(op.id);
    return;
  }
  let folder = "folder" in op ? folders.find(f => f.id === op.folder) : undefined;
  if ("folder" in op && op.folder && !folder) invalid("Choose an existing folder.");
  if (op.kind === "remove_folder") {
    library.folders = folders.filter(f => f.id !== op.folder);
    return;
  }
  if (op.kind === "rename_folder" || op.kind === "create_folder") {
    const title = op.name.replace(/\s+/g," ").normalize();
    if (folders.some(f => f !== folder && f.name.toLowerCase() === title.toLowerCase())) invalid("That folder name is already in use.");
    if (folder) {
      folder.name = title;
      return;
    }
    if (folders.length >= 100) invalid("You can have up to 100 personal folders.");
    folder = { id: uuidv7(), name: title, items: [] };
    folders.push(folder);
  }
  // An item belongs to at most one folder. Favorites are independent of placement.
  const moving = new Set(items);
  for (const f of folders) f.items = f.items.filter(id => !moving.has(id));
  folder?.items.push(...moving);
}

const counts = (r: Library) => ({ version: r.version, folders: r.folders.length, favorites: r.favorites.length });

export function libraryCommands(): CommandDefinition[] {
  return [
    defineCommand({
      ...human,
      name: "page.library",
      input: z.object({}).strict(),
      handler: ({ db }) => pageLibrary(db),
    }),
    defineCommand({
      ...human,
      name: "page.organize",
      kind: "update",
      input: z.object({ version: z.int().nonnegative(), change }).strict(),
      event: "page.library_updated",
      auditInput: i => ({ version: i.version, kind: i.change.kind }),
      auditResult: counts,
      eventPayload: counts,
      handler: async ({ db }, i) => {
        const op = i.change;
        const items = op.kind === "favorite" ? [op.id] : "items" in op ? op.items ?? [] : [];
        const library = await pageLibrary(db, items);
        if (library.version !== i.version) conflict();
        edit(library, op, items);
        const data = JSON.stringify({ favorites: library.favorites, folders: library.folders });
        const saved = i.version === 0
          ? await db.query<{ version: number }>(
            "insert into page_libraries(tenant_id,id,settings) values(app.tenant_id(),app.user_id(),$1) on conflict do nothing returning version", [data])
          : await db.query<{ version: number }>(
            "update page_libraries set version=version+1,settings=$1,updated_at=now() where id=app.user_id() and version=$2 returning version",
            [data, i.version]);
        if (!saved.rows[0]) conflict();
        return { ...library, version: saved.rows[0].version };
      },
    }),
  ];
}
