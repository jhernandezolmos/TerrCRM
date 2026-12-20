export interface Row { id: string; version: number; [field: string]: unknown }
export interface List { items: Row[]; next?: string | null; truncated?: boolean }
export interface Definition { api_name: string; display_label: string; is_custom: boolean }
export const titles = { account: "Accounts", contact: "Contacts", deal: "Deals" };
export type Kind = keyof typeof titles | "record";
export const titleOf = (r: Row) => String(r.name || [r.first_name, r.last_name].filter(Boolean).join(" ") || r.id);
export const labelOf = (key: string) => key.charAt(0).toUpperCase() + key.slice(1).replaceAll("_", " ");
export const show = (v: unknown) => v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);

export function allowedAction(permissions:readonly string[],object:string,action:string){
  return permissions.some(p=>p.startsWith(object+":"+action+":")||p.startsWith("*:"+action+":"));
}

export function formattedDate(value:unknown,withTime=false){
  if(!value)return "—";
  const raw=String(value);
  const date=new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw)?raw+"T00:00:00":raw);
  if(!Number.isFinite(date.getTime()))return raw;
  return date.toLocaleString(undefined,withTime?{dateStyle:"medium",timeStyle:"short"}:{dateStyle:"medium"});
}
export function displayValue(key:string,value:unknown){
  if(value==null||value==="")return "—";
  if(key.endsWith("_at"))return formattedDate(value,true);
  if(key.endsWith("_date"))return formattedDate(value);
  if(typeof value==="object"&&!Array.isArray(value)&&key.endsWith("_address"))return Object.values(value).filter(Boolean).join(", ");
  if(typeof value==="boolean")return value?"Yes":"No";
  return show(value);
}

// Keep the exact decimal string returned by Postgres. Only the decorative bar width uses floats.
export function formatAmount(total:string|null,unit:string|null){
  if(total===null)return "—";
  const [whole,fraction]=total.split(".");
  return (whole??"").replace(/\B(?=(\d{3})+(?!\d))/g,",")+(fraction?"."+fraction:"")+(unit?" "+unit:"");
}
