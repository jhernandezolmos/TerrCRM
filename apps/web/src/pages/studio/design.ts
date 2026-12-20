import { defaults, slugFor, type Draft } from "./templates.js";
import { readCommand } from "./types.js";

export type Connection = { kind: "table" | "count"; label: string; object: string; fields: string[]; limit: number };
export type TextBlock = { kind: "heading" | "text" | "callout"; text: string };
export type Block = Connection | TextBlock;
export const styles = { mist: "Lilac", ink: "Midnight", paper: "Paper" };
export type Layout = { style: keyof typeof styles; blocks: Block[] };
export const limits = [5, 12, 25, 50, 100];

const name = /^[a-z][a-z0-9_]{0,62}$/;
const plain = (s: unknown, max: number) => typeof s === "string" && !!s.trim() && s.length <= max && !s.includes("\0");
function isBlock(b: Block) {
  if (!b || typeof b !== "object") return false;
  if (b.kind === "count" || b.kind === "table") {
    return plain(b.label, 120) && typeof b.object === "string" && name.test(b.object)
      && limits.includes(b.limit) && Array.isArray(b.fields)
      && (b.kind === "count" ? b.fields.length === 0 : b.fields.length > 0 && b.fields.length <= 16)
      && new Set(b.fields).size === b.fields.length && b.fields.every(f => typeof f === "string" && name.test(f));
  }
  return "text" in b && ["heading", "text", "callout"].includes(b.kind) && plain(b.text, b.kind === "heading" ? 160 : 4000);
}
function escape(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
const css = [
  ".sheet>*{min-width:0}.sheet p,.sheet h2{white-space:pre-wrap}",
  ".figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:16px}",
  ".figure{display:grid;gap:8px}.figure strong{font-size:30px;font-variant-numeric:tabular-nums;line-height:1.15}",
  ".sheet .highlight{padding:18px 22px;border-radius:var(--terr-radius-card)}",
  ".mist .highlight{background:var(--terr-color-brand-mist);color:var(--terr-color-brand-midnight)}",
  ".ink .highlight{background:var(--terr-color-brand-midnight);color:var(--terr-color-text-inverse)}",
  ".paper .highlight{background:var(--terr-color-background-surface);border:1px solid var(--terr-color-border-subtle)}",
  ".sheet .callout{border-left:4px solid var(--terr-color-brand-violet)}",
].join("\n");

function renderBlock(b: Block): string {
  if ("text" in b) {
    const text = escape(b.text);
    if (b.kind === "heading") return "<h2>"+text+"</h2>";
    return b.kind === "callout" ? '<p class="highlight callout">'+text+"</p>" : "<p>"+text+"</p>";
  }
  const object = 'data-terr-object="'+escape(b.object)+'"';
  if (b.kind === "count") {
    return '<div class="figure highlight"><span>'+escape(b.label)+'</span><strong '+object+' data-terr-mode="count"></strong></div>';
  }
  return '<section class="t-stack t-card"><h2>'+escape(b.label)+'</h2><div '+object
    +' data-terr-mode="list" data-terr-fields="'+escape(b.fields.join(","))+'" data-terr-limit="'+b.limit+'"></div></section>';
}

// The comment contains only layout choices. It is never executed, parsed as DOM, or populated with query results.
const prefix = "<!--terr-layout-v1 ";
export function renderLayout(layout: Layout) {
  const metadata = JSON.stringify(layout).replace(/[<>&-]/g, c => "\\u"+c.charCodeAt(0).toString(16).padStart(4, "0"));
  const lines = ["<style>"+css+"</style>", '<div class="t-stack sheet '+layout.style+'">'];
  layout.blocks.forEach((b, index) => {
    if (b.kind === "count" && layout.blocks[index-1]?.kind !== "count") lines.push('<section class="figures">');
    lines.push(renderBlock(b));
    if (b.kind === "count" && layout.blocks[index+1]?.kind !== "count") lines.push("</section>");
  });
  return [...lines, "</div>", prefix+metadata+"-->"].join("\n");
}
function commands(layout: Layout) {
  return [...new Set(layout.blocks.flatMap(b => "object" in b ? [readCommand(b.object)] : []))];
}
export function designDraft(draft: Draft, layout: Layout): Draft {
  return { ...draft, html: renderLayout(layout),
    manifest: { ...defaults("page"), description: draft.manifest.description, reads: commands(layout) } };
}

// Imported or hand-edited HTML must never be silently overwritten by stale layout metadata.
export function readLayout(draft: Draft): Layout | null {
  const { html, manifest: m } = draft;
  const marker = html.lastIndexOf(prefix);
  if (m.kind !== "page" || marker < 0 || !html.endsWith("-->") || m.objects.length || m.slots.length || m.writes.length
    || Object.values(m.storage).some(Boolean)) return null;
  try {
    const layout: Layout = JSON.parse(html.slice(marker+prefix.length, -3));
    if (typeof layout.style !== "string" || !Object.hasOwn(styles, layout.style) || !Array.isArray(layout.blocks)
      || !layout.blocks.every(isBlock) || html !== renderLayout(layout)) return null;
    const reads = commands(layout);
    return reads.length === m.reads.length && reads.every(r => m.reads.includes(r)) ? layout : null;
  } catch { return null; }
}

const count = (object: string, label: string): Connection => ({kind:"count", object, label, fields:[], limit:12});
const table = (object: string, label: string, fields: string[]): Connection => ({kind:"table", object, label, fields, limit:12});
function starter(title: string, description: string, style: Layout["style"], blocks: Block[]) {
  return designDraft({title, slug:slugFor(title), html:"", manifest:{...defaults("page"), description}}, {style, blocks});
}
export const starters = {
  blank: starter("", "", "mist", []),
  sales: starter("Sales overview", "See deal values and close dates alongside record counts.", "ink", [
    count("account", "Accounts"), count("contact", "Contacts"), count("deal", "Deals"),
    table("deal", "Deal pipeline", ["name", "amount", "currency", "close_date", "next_step"]),
  ]),
  directory: starter("Account directory", "Look up companies and the people you work with.", "mist", [
    count("account","Accounts"), count("contact","Contacts"),
    table("account","Companies",["name","industry","country","website"]),
    table("contact","People",["last_name","first_name","title","email"]),
  ]),
  work: starter("Task tracker", "Review deadlines, priorities and recorded activity.", "paper", [
    {kind:"callout",text:"Check due dates and priorities before your next round of follow-ups."},
    table("task","Tasks",["subject","due_date","priority","status"]),
    table("activity","Activity log",["subject","type","occurred_at"]),
  ]),
  agenda: starter("Meeting agenda", "Plan a discussion, capture decisions and agree on owners.", "mist", [
    {kind:"callout",text:"Goal for this meeting\nDescribe the decision the team needs to make."},
    {kind:"heading",text:"Discussion topics"},
    {kind:"text",text:"1. Review progress since the last meeting.\n2. Discuss open questions.\n3. Agree on the next step."},
    {kind:"heading",text:"Decisions and owners"},
    {kind:"text",text:"Record each decision, who will follow up and the due date."},
  ]),
  handbook: starter("Team handbook", "Share team routines, onboarding steps and contact points.", "paper", [
    {kind:"heading",text:"Getting started"},
    {kind:"text",text:"Introduce your team and describe who to ask for help."},
    {kind:"heading",text:"Our weekly routine"},
    {kind:"text",text:"Monday · Review the pipeline and open tasks.\nFriday · Update deal notes and agree on follow-ups."},
    {kind:"callout",text:"Keep contact details on the relevant CRM records. Share this guide with the people who need it."},
  ]),
};
export function withoutLayout(html: string) {
  return html.slice(0, html.lastIndexOf(prefix)).trimEnd();
}
