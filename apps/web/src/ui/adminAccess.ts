import type { Me } from "../api.js";

export function adminAccess(me: Me) {
  const has = (area: string) => me.permissions.includes("*:admin:all") || me.permissions.includes(area+":admin:all");
  const workspace = has("tenant");
  const objects = has("schema");
  return { workspace, objects, start: workspace ? "/admin" : objects ? "/admin/objects" : null };
}
