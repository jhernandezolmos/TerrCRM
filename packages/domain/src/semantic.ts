/**
 * Semantic search on activities (notes, calls, meetings), D25. Off unless the deployment has an embedder (spike 7
 * picks the model) and the tenant turned it on. The worker embeds; this command only embeds the query. Results are
 * activities the caller can read (RLS on `embeddings` follows the activity), with their fields filtered as usual.
 */
import { defineCommand, fieldAccess, TerrError, type CommandDefinition } from "@terr/core";
import { z } from "zod";
import { sensitivities, visibleFields, type Row } from "./records.js";

/** Initial limits, not measured. */
const SEMANTIC_DEFAULT_LIMIT = 10;
const SEMANTIC_MAX_LIMIT = 20;

export function semanticSearchCommands(): CommandDefinition[] {
  const search = defineCommand({
    name: "activity.semantic_search",
    objectType: "activity",
    kind: "read",
    rbacAction: "read",
    defaultPolicy: "auto",
    input: z.object({ q: z.string().trim().min(1).max(500), limit: z.int().min(1).max(SEMANTIC_MAX_LIMIT).default(SEMANTIC_DEFAULT_LIMIT) }).strict(),
    handler: async ({ actor, db, services }, i) => {
      const tenant = await db.query<{ semantic_search: boolean }>("select semantic_search from tenants where id = app.tenant_id()");
      if (!tenant.rows[0]?.semantic_search) throw new TerrError("conflict", "semantic search is off for this tenant");
      if (!services?.embedQuery) throw new TerrError("model_unavailable", "semantic search is not available on this deployment");
      // Matching on text the caller may not see would reveal it: both embedded fields must be visible.
      const s = await sensitivities(db, "activity");
      if (["subject", "body"].some((f) => fieldAccess(actor, "activity", f, s[f]) === "hidden")) {
        throw new TerrError("forbidden", "semantic search needs access to activity subjects and bodies");
      }
      const { model, vector } = await services.embedQuery(i.q);
      const literal = `[${vector.join(",")}]`;
      const { rows } = await db.query<Row & { score: number }>(
        `select a.*, 1 - (e.embedding <=> $1::vector) as score
           from embeddings e join activities a on a.tenant_id = e.tenant_id and a.id = e.record_id and a.deleted_at is null
          where e.object_type = 'activity' and e.model = $2 and e.dims = $3
          order by e.embedding <=> $1::vector limit $4`,
        [literal, model, vector.length, i.limit],
      );
      const items = await visibleFields(db, actor, "activity", rows);
      return { model, items: items.map((r, n) => ({ ...r, score: Number(rows[n]!.score) })) };
    },
  });
  return [search];
}
