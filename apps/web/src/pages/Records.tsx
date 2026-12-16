import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router";
import { read } from "../api.js";
import { useAccess } from "../session.js";
import { EmptyState, ErrorState, Loading } from "../ui/states.js";

export interface Row { id: string; version: number; [field: string]: unknown }
export interface List { items: Row[]; next?: string | null; truncated?: boolean }
interface Definition { api_name: string; display_label: string; is_custom: boolean }
export const titles = { account: "Accounts", contact: "Contacts", deal: "Deals" };
export type Kind = keyof typeof titles | "record";
export const titleOf = (r: Row) => String(r.name || [r.first_name, r.last_name].filter(Boolean).join(" ") || r.id);
export const labelOf = (key: string) => key.charAt(0).toUpperCase() + key.slice(1).replaceAll("_", " ");
export const show = (v: unknown) => v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);

export function Objects() {
  const result = useQuery({ queryKey: ["objects"], queryFn: () => read<{ items: Definition[] }>("object.list") });
  if (result.isPending) return <Loading />;
  if (result.isError) return <ErrorState error={result.error} />;
  const objects = result.data.items.filter(o => o.is_custom);
  return <section className="stack"><h1>Custom objects</h1>
    {!objects.length && <EmptyState title="No custom objects yet" />}
    {objects.map(o => <Link className="panel" key={o.api_name} to={o.api_name}>{o.display_label || o.api_name}</Link>)}
  </section>;
}

export function Records({ kind }: { kind: Kind }) {
  const { object } = useParams();
  const access = useAccess();
  const [params, set] = useSearchParams();
  const scope = params.get("scope") || "all";
  const q = params.get("q")?.trim() || "";
  const sort = params.get("sort");
  const cursors = params.getAll("after");
  const title = kind === "record" ? labelOf(object ?? "") : titles[kind];
  const input = {
    ...(object ? { object } : {}),
    ...(q ? { q, limit: 50 } : {
      limit: 25, after: cursors.at(-1), deleted: scope === "deleted",
      ...(scope === "mine" && access.state === "ready" ? { owner_id: access.me.userId } : {}),
    }),
  };
  const result = useQuery({
    queryKey: ["records", kind, input],
    queryFn: () => read<List>(kind + (q ? ".search" : ".list"), input),
  });
  const rows = [...(result.data?.items ?? [])];
  if (sort) rows.sort((a,b) => titleOf(a).localeCompare(titleOf(b)) * (sort === "desc" ? -1 : 1));
  const fields = kind === "contact" ? ["title","email","phone"] : kind === "account" ? ["industry","website","country"] :
    kind === "deal" ? ["amount","close_date","next_step"] : ["updated_at"];
  function change(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (key !== "sort") next.delete("after");
    if (key === "scope") next.delete("q");
    if (key === "q" && value) next.delete("scope");
    if (value) next.set(key,value);
    else next.delete(key);
    set(next);
  }
  function page(forward: boolean) {
    const next = new URLSearchParams(params);
    next.delete("after");
    for (const cursor of forward ? [...cursors, result.data?.next] : cursors.slice(0,-1)) if (cursor) next.append("after",cursor);
    set(next);
  }
  return <section className="stack">
    <h1>{title}</h1>
    <div className="panel stack">
      <div className="toolbar">
        <form className="toolbar" key={q} onSubmit={event => {
          event.preventDefault();
          change("q", String(new FormData(event.currentTarget).get("q")).trim());
        }}>
          <input type="search" aria-label="Search records" name="q" maxLength={200} placeholder={'Search ' + title.toLowerCase()} defaultValue={q}/>
          <button className="button">Search</button>
        </form>
        <select aria-label="Show records" value={scope} onChange={e => change("scope",e.target.value)}>
          <option value="all">All active</option><option value="mine">Owned by me</option><option value="deleted">Deleted</option>
        </select>
        <select aria-label="Sort this page" value={sort ?? ""} onChange={e => change("sort",e.target.value)}>
          <option value="">{q ? "Best match" : "Original order"}</option><option value="asc">Page A–Z</option><option value="desc">Page Z–A</option>
        </select>
        {params.size > 0 && <button className="quiet" onClick={() => set({})}>Reset</button>}
      </div>
      {result.isPending ? <Loading /> : result.isError ? <ErrorState error={result.error} action={<button className="button" onClick={() => void result.refetch()}>Retry</button>} /> :
        !rows.length ? <EmptyState title={q ? "No matches" : "No records in this view"} /> :
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th>{fields.map(f => <th key={f}>{labelOf(f)}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}><td><strong>{titleOf(row)}</strong></td>
            {fields.map(f => <td key={f}>{show(row[f])}</td>)}</tr>)}</tbody>
        </table></div>}
      {result.data && <div className="toolbar">
        <p role="status">{rows.length} shown{q && (rows.length === 50 || result.data.truncated) ? " · Refine your search to see more matches" : ""}</p>
        {!!cursors.length && <button className="quiet" onClick={() => page(false)}>Previous page</button>}
        {result.data.next && <button className="quiet" onClick={() => page(true)}>Next page</button>}
      </div>}
    </div>
  </section>;
}
