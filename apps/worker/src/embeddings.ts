/**
 * Embeddings for semantic search (D25): finds activities whose text has no vector for the current model (or whose
 * text changed), embeds them with the local embedder, and drops vectors that no longer apply (activity deleted or a
 * draft, tenant switched semantic search off, or the embedded fields became restricted). terr_system sees activity
 * text only for tenants with semantic search on (0016). Logs carry counts only.
 */
import { createLogger } from "@terr/core";
import type { Embedder } from "@terr/llm";
import type { Pool } from "pg";

const log = createLogger("embeddings");
/** Initial defaults, not measured (spike 7 sizes them). */
export const EMBED_BATCH = 32;
export const EMBED_MAX_CHARS = 8000;

/** What gets embedded per activity: subject and body unless a tenant marked them restricted; `$1` max chars. */
const SOURCE = `
  with restricted as (
    select f.tenant_id, f.api_name from field_definitions f
      join object_definitions o on o.tenant_id = f.tenant_id and o.id = f.object_id
     where o.api_name = 'activity' and f.api_name in ('subject', 'body') and f.sensitivity = 'restricted'
  ),
  src as (
    select a.tenant_id, a.id,
           left(concat_ws(E'\\n\\n',
             case when not exists (select 1 from restricted r where r.tenant_id = a.tenant_id and r.api_name = 'subject') then nullif(a.subject, '') end,
             case when not exists (select 1 from restricted r where r.tenant_id = a.tenant_id and r.api_name = 'body') then nullif(a.body, '') end), $1) as content
      from activities a
     where a.deleted_at is null and a.status = 'done'
  )`;

export async function embedPending(system: Pool, embedder: Embedder, opts: { batch?: number; maxChars?: number } = {}): Promise<{ embedded: number; removed: number }> {
  const maxChars = opts.maxChars ?? EMBED_MAX_CHARS;
  const removed = await system.query(
    `${SOURCE}
     delete from embeddings e where e.object_type = 'activity'
        and not exists (select 1 from src where src.tenant_id = e.tenant_id and src.id = e.record_id and src.content <> '')`,
    [maxChars],
  );
  const { rows } = await system.query<{ tenant_id: string; id: string; content: string; sha: string }>(
    `${SOURCE}
     select tenant_id, id, content, encode(sha256(convert_to(content, 'UTF8')), 'hex') as sha from src
      where content <> '' and not exists (
        select 1 from embeddings e where e.tenant_id = src.tenant_id and e.object_type = 'activity' and e.record_id = src.id
           and e.model = $2 and e.chunk = 0 and e.content_sha256 = encode(sha256(convert_to(src.content, 'UTF8')), 'hex'))
      order by tenant_id, id limit $3`,
    [maxChars, embedder.model, opts.batch ?? EMBED_BATCH],
  );
  if (rows.length === 0) return { embedded: 0, removed: removed.rowCount ?? 0 };
  const vectors = await embedder.embed(rows.map((r) => r.content));
  for (const [n, r] of rows.entries()) {
    const v = vectors[n]!;
    await system.query(
      `insert into embeddings (tenant_id, object_type, record_id, chunk, model, dims, content_sha256, embedding)
       values ($1, 'activity', $2, 0, $3, $4, $5, $6::vector)
       on conflict (tenant_id, object_type, record_id, model, chunk)
       do update set dims = excluded.dims, content_sha256 = excluded.content_sha256, embedding = excluded.embedding, created_at = now()`,
      [r.tenant_id, r.id, embedder.model, v.length, r.sha, `[${v.join(",")}]`],
    );
  }
  log.info("embedded", { count: rows.length, model: embedder.model });
  return { embedded: rows.length, removed: removed.rowCount ?? 0 };
}
