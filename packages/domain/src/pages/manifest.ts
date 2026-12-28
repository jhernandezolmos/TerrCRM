import { createHash } from "node:crypto";
import { TerrError, type Queryable } from "@terr/core";
import { parse as parseScript } from "acorn";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod";
import { MCP_TOOLS } from "../mcp.js";
import { objectName, objectTable } from "../objects.js";
import { checkAttribute, htmlTags, libraries, resolveModule, safeCss, svgTags } from "./allowed.js";

export const kind = z.enum(["page", "app", "widget", "action"]);
export const slot = z.enum(["home", "record.sidebar", "record.header", "list.toolbar"]);
export const slots = { page: [], app: [], widget: ["home", "record.sidebar"], action: ["record.header", "list.toolbar"] } as const;
export const scope = z.enum(["page", "user", "record"]);
export const title = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\r\n\0]+$/);
export const slug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const html = z.string().min(1).max(524288);
const commands = z.array(z.string().max(80)).max(50);
export const manifest = z
  .object({
    kind,
    description: z.string().trim().max(500).default(""),
    objects: z.array(objectName).max(50).default([]),
    slots: z.array(slot).max(4).default([]),
    reads: commands.default([]),
    writes: commands.default([]),
    storage: z
      .object({ page: z.boolean().default(false), user: z.boolean().default(false), record: z.boolean().default(false) })
      .strict()
      .prefault({}),
    connections: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,40}\.[a-z][a-z0-9_]{0,40}$/)).max(20).optional(),
  })
  .strict();
export type Manifest = z.infer<typeof manifest>;
export type PageKind = Manifest["kind"];
export type Slot = z.infer<typeof slot>;

const allowed = Object.keys(MCP_TOOLS).filter((n) => /^(account|contact|deal|record|activity|task|pipeline)\./.test(n));
export const kit = {
  slots,
  limits: { page: 524288, app: 524288, widget: 65536, action: 65536 },
  reads: allowed.filter((n) => /\.(get|list|for_record)$/.test(n) && MCP_TOOLS[n]?.profile === "read"),
  writes: allowed.filter((n) => /\.(create|update)$/.test(n) && MCP_TOOLS[n]?.profile === "write-propose"),
  classes:
    "t-row t-stack t-card t-stat t-table t-badge t-empty t-muted t-field t-input t-select t-btn t-btn--primary t-btn--small t-btn--danger",
  bridge: [
    "await terr.context() -> kind, object?, recordId?, selectedIds?, slot?",
    "await terr.viewer() -> displayName, locale, timezone",
    "await terr.query(command,input) -> result. Lists return {items}. For a record use its get or activity/task.for_record with object_type and record_id.",
    "await terr.run(command,input,{summary}) -> {status,result?} or {status,proposalId}. Requires confirmation. Disabled in preview.",
    "await terr.external('connection.request',{name:value}) -> JSON from an outside service. An administrator sets up the connection and the manifest lists it under connections.",
    "await terr.storage.user.get(key) -> {value,version} or null. Use .set(key,value,version) with 0 for a new key. Scopes page, user and record. Disabled in preview.",
    "terr.open({object,id}), terr.toast(text), terr.resize(), terr.close({refresh:true})",
  ],
  format:
    "One HTML document with inline CSS and JavaScript. Scripts run in an isolated interpreter with a DOM: elements, events, forms, inline SVG, classList, style, dataset, innerHTML (cleaned), querySelector, timers, requestAnimationFrame, Intl formatting and console (shown in preview). Unavailable by design: network, external files, eval, cookies, browser storage, canvas and inline event attributes.",
  modules:
    'Use <script type="module"> for imports. Built in: terr, preact, preact/hooks, preact/compat (also as react and react-dom/client), htm and htm/preact. Add your own with <script type="module" data-module="card.js"> and import them as "./card.js". Example: import { html, render, useState } from "htm/preact".',
  binding:
    'Use <div data-terr-object="account" data-terr-fields="name,website"></div> and declare account.list. A custom object uses record.list. Set data-terr-mode="record" for a record context and declare the corresponding get command.',
};

export type TreeNode = string | { tag: string; attrs: Record<string, string>; children: TreeNode[] };
export type PageScript = { code: string; module: boolean; name: string; lazy: boolean };
export type DocumentTree = { children: TreeNode[]; styles: string[]; scripts: PageScript[]; body: Record<string, string> };
type Node = DefaultTreeAdapterMap["node"];
type Element = DefaultTreeAdapterMap["element"];
export function invalid(message: string): never {
  throw new TerrError("validation_failed", message);
}
const checkStyle = (css: string) => {
  if (!safeCss(css)) invalid("Remove external CSS, url(), imports and CSS escapes. Use inline styles and gradients.");
};
function checkImports(scripts: PageScript[]) {
  const names = scripts.filter((s) => s.module).map((s) => s.name);
  if (new Set(names).size !== names.length) invalid("Give each module its own name.");
  const own = (path: string) => names.includes(path);
  for (const script of scripts) {
    let program;
    try {
      program = parseScript(script.code, script.module
        ? { ecmaVersion: 2024, sourceType: "module" }
        : { ecmaVersion: 2024, sourceType: "script", allowAwaitOutsideFunction: true });
    } catch (e) {
      const line = (e as { loc?: { line: number } }).loc?.line;
      invalid(`Check the syntax in your inline script${line ? ` (line ${line}${script.module ? ` of ${script.name}` : ""})` : ""}. Imports need <script type="module">.`);
    }
    for (const statement of program.body) {
      if (!("source" in statement) || typeof statement.source?.value !== "string") continue;
      const name = statement.source.value;
      if (!resolveModule(script.name, name, own))
        invalid(`The import “${name.slice(0, 80)}” is unavailable. Use a built-in library (${libraries.join(", ")}) or add the file to this item.`);
    }
  }
}
export const reader = (obj: string, method: "list" | "get") =>
  `${["account", "contact", "deal", "activity", "task"].includes(obj) ? obj : "record"}.${method}`;
const content = (e: Element) => e.childNodes.map((n) => ("value" in n ? n.value : "")).join("");
function compile(source: string, m: Manifest): DocumentTree {
  if (!source.trim() || source.includes("\0")) invalid("Use a nonempty UTF-8 HTML file.");
  const tree: DocumentTree = { children: [], styles: [], scripts: [], body: {} };
  const parsed = parse(source, {
    onParseError: (e) => {
      if (e.code !== "missing-doctype" && e.code !== "non-void-html-element-start-tag-with-trailing-solidus") {
        invalid(`Check the markup on line ${e.startLine} (${e.code}).`);
      }
    },
  });
  let count = 0;
  function walk(n: Node, out: TreeNode[], depth: number) {
    if (++count > 15000 || depth > 64) invalid("The document has too many elements or nested levels.");
    if ("value" in n) {
      out.push(n.value);
      return;
    }
    if (!("tagName" in n)) return;
    const tag = n.tagName;
    if (tag === "meta" && n.attrs.every((a) => ["charset", "name", "content"].includes(a.name))) return;
    if (tag === "title") return;
    if (tag === "style") {
      const css = content(n);
      checkStyle(css);
      tree.styles.push(css);
      return;
    }
    if (tag === "script") {
      if (n.attrs.some((a) => !["type", "id", "data-module", "data-entry"].includes(a.name)))
        invalid("Use inline scripts only. Remove script src and extra attributes.");
      const attr = (name: string) => n.attrs.find((a) => a.name === name)?.value;
      const type = attr("type");
      if (type === "application/json" && attr("id") === "terr-manifest") return;
      if (type && !["text/javascript", "application/javascript", "module"].includes(type))
        invalid("Only inline JavaScript is supported.");
      const name = attr("data-module") ?? attr("data-entry") ?? `script-${tree.scripts.length + 1}.js`;
      if (!/^[\w@.-]+(\/[\w@.-]+)*$/.test(name) || name.length > 200) invalid("Use a simple file name for each module, such as card.js.");
      tree.scripts.push({ code: content(n), module: type === "module", name, lazy: attr("data-module") !== undefined });
      return;
    }
    const svg = n.namespaceURI === "http://www.w3.org/2000/svg";
    const known = svg ? svgTags.has(tag) : htmlTags.has(tag);
    if (!known && !["html", "head", "body"].includes(tag))
      invalid(`The <${tag.slice(0, 40)}> element is unavailable. Use self-contained HTML.`);
    const attrs: Record<string, string> = {};
    for (const { name, value } of n.attrs) {
      if (name === "style") checkStyle(value);
      const verdict = checkAttribute(tag, name, value);
      if (verdict === "skip") continue;
      if (verdict === "refuse" && name === "type")
        invalid("Use text or selection controls. Files, passwords and image inputs are unavailable.");
      if (verdict === "refuse") invalid(`Remove ${name.slice(0, 35)} on <${tag}>. Use local content, addEventListener and terr.open for records.`);
      attrs[name] = value;
    }
    const obj = attrs["data-terr-object"];
    if (obj !== undefined) {
      if (!objectName.safeParse(obj).success) invalid("Use an object API name for the data connection.");
      const mode = attrs["data-terr-mode"] ?? "list";
      if (!["list", "count", "record"].includes(mode)) invalid("Choose list, count or record for the data connection.");
      const cmd = reader(obj, mode === "record" ? "get" : "list");
      if (!m.reads.includes(cmd)) invalid(`Declare ${cmd} in the read permissions for this connection.`);
      if (mode === "record" && !m.objects.includes(obj)) invalid("Include the record object in the placement settings.");
      const fields = (attrs["data-terr-fields"] ?? "").split(",").map((f) => f.trim());
      if (mode !== "count" && (fields.length > 16 || fields.some((f) => !objectName.safeParse(f).success)))
        invalid("Choose between 1 and 16 field API names for each connection.");
    }
    let inside = out;
    if (tag === "body") tree.body = attrs;
    if (known) {
      inside = [];
      out.push({ tag, attrs, children: inside });
    }
    for (const child of n.childNodes) walk(child, inside, depth + 1);
  }
  for (const child of parsed.childNodes) walk(child, tree.children, 0);
  checkImports(tree.scripts);
  if (!tree.children.some((n) => typeof n !== "string" || n.trim()) && !tree.scripts.length)
    invalid("Add some visible content or an inline script.");
  return tree;
}

export function inspect(source: string, expected: PageKind, m: Manifest) {
  const size = Buffer.byteLength(source);
  if (size > kit.limits[expected]) invalid(`This ${expected} must fit in ${kit.limits[expected] / 1024} KiB.`);
  if (m.kind !== expected) invalid("The manifest kind must match the item.");
  if (m.reads.some((n) => !kit.reads.includes(n)) || m.writes.some((n) => !kit.writes.includes(n)))
    invalid("Use only supported read, create and update commands in the correct list.");
  if (m.slots.some((s) => !(slots[m.kind] as readonly string[]).includes(s))) invalid("Choose slots that match the item kind.");
  const standalone = m.kind === "page" || m.kind === "app";
  if (standalone && m.objects.length) invalid("A full page or app has no placement objects.");
  if (!standalone && !m.slots.length) invalid("Choose where this item can appear.");
  if (m.slots.some((s) => s !== "home") && !m.objects.length) invalid("Choose an object for record and list slots.");
  if (m.storage.record && !m.slots.some((s) => s.startsWith("record."))) invalid("Record storage requires a record placement.");
  for (const list of [m.reads, m.writes, m.slots, m.objects])
    if (new Set(list).size !== list.length) invalid("Remove duplicate permissions or slots.");
  const warnings = /[\w.-]+@[\w.-]+\.[a-z]{2,}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|\b(?:\d[ ()+.-]?){10,}\b/i.test(source)
    ? [
        "The file may contain personal data or record IDs. Remove pasted data before sharing. Connect to Terr to respect each viewer’s access.",
      ]
    : [];
  return { tree: compile(source, m), warnings, size };
}

export async function validate(db: Queryable, source: string, expected: PageKind, m: Manifest) {
  const checked = inspect(source, expected, m);
  const objects = new Set(m.objects);
  function collect(nodes: TreeNode[]) {
    for (const node of nodes)
      if (typeof node !== "string") {
        const obj = node.attrs["data-terr-object"];
        if (obj) objects.add(obj);
        collect(node.children);
      }
  }
  collect(checked.tree.children);
  if (objects.size > 50) invalid("Too many connected objects.");
  for (const obj of objects) {
    if (!(await objectTable(db, obj)) || (m.objects.includes(obj) && ["activity", "task"].includes(obj)))
      invalid("Choose an existing, supported object.");
  }
  return checked;
}

// Normalize defaulted keys in the same order after a JSONB round trip.
export function digest(name: string, source: string, m: Manifest) {
  return createHash("sha256")
    .update(JSON.stringify([name, source, manifest.parse(m)]))
    .digest("hex");
}
