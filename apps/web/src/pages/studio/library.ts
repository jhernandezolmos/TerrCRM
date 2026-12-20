import type { Draft } from "./templates.js";
import type { PageRow } from "./types.js";

export type Folder = { id: string; name: string; items: string[] };
export type Library = { version: number; favorites: string[]; folders: Folder[] };
export type Change =
  | { kind: "favorite"; id: string; on: boolean }
  | { kind: "create_folder"; name: string; items?: string[] }
  | { kind: "rename_folder"; folder: string; name: string }
  | { kind: "remove_folder"; folder: string }
  | { kind: "move"; folder: string | null; items: string[] };

export const empty: Library = { version: 0, favorites: [], folders: [] };
export const filters = { search: "", view: "all", kind: "all", status: "all", order: "recent" };
export type Filters = typeof filters;

// In the reader library even a manager should see the live version's title and description.
export function libraryRows(rows: PageRow[], studio: boolean) {
  if (studio) return rows.filter(p => p.manager);
  return rows.filter(p => p.kind === "page" && p.status === "published" && p.live != null)
    .map(p => ({ ...p, title: p.live_title ?? "", description: p.live_description ?? "" }));
}

export function organize(rows: PageRow[], library: Library, filter: Filters) {
  const favorites = new Set(library.favorites);
  const filed = new Map<string, Folder>();
  const visible = new Set(rows.map(p => p.id));
  const counts = new Map<string, number>();
  for (const folder of library.folders) {
    for (const id of folder.items) filed.set(id, folder);
    counts.set(folder.id, folder.items.filter(id => visible.has(id)).length);
  }
  counts.set("all", rows.length);
  counts.set("favorites", rows.filter(p => favorites.has(p.id)).length);
  counts.set("unfiled", rows.filter(p => !filed.has(p.id)).length);
  const text = filter.search.trim().toLowerCase();
  const matches = rows.filter(p => {
    if (filter.view === "favorites" && !favorites.has(p.id)) return false;
    if (filter.view === "unfiled" && filed.has(p.id)) return false;
    if (!["all","favorites","unfiled"].includes(filter.view) && filed.get(p.id)?.id !== filter.view) return false;
    if (filter.kind !== "all" && p.kind !== filter.kind) return false;
    if (filter.status === "draft") {
      if (p.status !== "draft" && !(p.live && p.number !== p.live)) return false;
    } else if (filter.status !== "all" && p.status !== filter.status) return false;
    return [p.title, p.description, p.slug, filed.get(p.id)?.name].join(" ").toLowerCase().includes(text);
  });
  // page.list already orders by last update with a stable id tie-breaker.
  if (filter.order === "title") matches.sort((a,b) => a.title.localeCompare(b.title,undefined,{numeric:true,sensitivity:"base"}));
  if (filter.order === "oldest") matches.reverse();
  return { counts, favorites, filed, matches };
}

export function duplicateDraft(p: Draft): Draft {
  return {
    title: ("Copy of " + p.title).slice(0,120).trimEnd(),
    slug: ("copy-of-" + p.slug).slice(0,80).replace(/-+$/,""),
    html: p.html,
    manifest: p.manifest,
  };
}
