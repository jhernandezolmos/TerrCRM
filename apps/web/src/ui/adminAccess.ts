import type { Me } from "../api.js";

export function adminAccess(me: Me) {
  const has = (area: string) => me.permissions.includes("*:admin:all") || me.permissions.includes(area+":admin:all");
  const workspace = has("tenant");
  const objects = has("schema");
  const pipelines = has("pipeline");
  return { access:me.permissions.includes("*:admin:all"), workspace, objects, pipelines, start: workspace ? "/admin" : objects ? "/admin/objects" : pipelines ? "/admin/pipelines" : null };
}
