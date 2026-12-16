export interface Row { id: string; version: number; [field: string]: unknown }
export interface List { items: Row[]; next?: string | null; truncated?: boolean }
export interface Definition { api_name: string; display_label: string; is_custom: boolean }
export const titles = { account: "Accounts", contact: "Contacts", deal: "Deals" };
export type Kind = keyof typeof titles | "record";
export const titleOf = (r: Row) => String(r.name || [r.first_name, r.last_name].filter(Boolean).join(" ") || r.id);
export const labelOf = (key: string) => key.charAt(0).toUpperCase() + key.slice(1).replaceAll("_", " ");
export const show = (v: unknown) => v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
