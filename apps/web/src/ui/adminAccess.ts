import type { Me } from "../api.js";

export function adminAccess(me: Me) {
  const has = (area: string) => me.permissions.includes("*:admin:all") || me.permissions.includes(area+":admin:all");
  const workspace = has("tenant");
  const objects = has("schema");
  const pipelines = has("pipeline");
  const policy=has("ai_policy") && (me.permissions.includes("schema:read:all") || me.permissions.includes("*:read:all"));
  const audit=has("audit");
  const pages=has("page")||me.permissions.some(p=>p.startsWith("page:approve:"));
  return { pages,policy,audit, access:me.permissions.includes("*:admin:all"), workspace, objects, pipelines, start: workspace ? "/admin" : objects ? "/admin/objects" : pipelines ? "/admin/pipelines" : policy ? "/admin/policy" : audit ? "/admin/audit" : pages ? "/admin/pages" : null };
}
