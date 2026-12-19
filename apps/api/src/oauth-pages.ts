/**
 * Minimal server-rendered OAuth pages (C4, D34): sign-in and consent for MCP clients until the web UI (milestone D)
 * takes them over. Plain HTML, no script, design tokens from design/terr-app/system/tokens.css and the canonical
 * light logo (terr-logo-light.svg, copied verbatim apart from its size and title id). Everything a client sends
 * (its name, redirect host) is escaped and labelled as unverified.
 */

/** design/terr-app/system/assets/terr-logo-light.svg */
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 272 66" role="img" aria-labelledby="terr-title" width="102" height="25"><title id="terr-title">Terr</title><path d="M16 0H48Q64 0 64 16V48Q64 64 48 64H2Q0 64 0 62V16Q0 0 16 0Z" fill="#AC9AF0"/><path d="M29 10H41L38 23H48L46 32H36L32 48Q31 53 36 53H42L40 61Q35 63 30 63Q17 63 20 50L25 32H18L20 23H26Z" fill="#171F36" transform="translate(0 -2)"/><g fill="#171F36"><g transform="translate(84 -4) scale(1 1.08)"><path d="M8 8H23V22H36V34H23V47Q23 51 28 51H35V62H24Q8 62 8 47V34H0V22H8Z"/><path fill-rule="evenodd" d="M46 44H14Q15 52 24 52Q31 52 36 47L44 55Q36 63 24 63Q0 63 0 42Q0 21 24 21Q47 21 47 42V44ZM14 35H33Q31 29 24 29Q17 29 14 35Z" transform="translate(40 0)"/><path d="M0 23H14V29Q19 21 31 22V36Q17 33 15 45V62H0Z" transform="translate(92 0)"/><path d="M0 23H14V29Q19 21 31 22V36Q17 33 15 45V62H0Z" transform="translate(128 0)"/></g></g><circle cx="258" cy="56" r="7" fill="#AC9AF0"/></svg>`;

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const CSS = `
:root{--midnight:#171f36;--violet:#6954c7;--violet-hover:#5842b4;--canvas:#f7f8fc;--surface:#ffffff;--text:#28334a;--text-2:#667188;
--border:#e4e8f0;--control:#818ba1;--focus:#6954c7;--danger:#b03049;--danger-bg:#fcebf0;--warn:#866017;--warn-bg:#fbf1d9;--mist:#eeebfb;
--ui:"Avenir Next",Avenir,"Segoe UI",system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--text);font:14px/1.5 var(--ui)}
main{max-width:480px;margin:48px auto;padding:0 16px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:32px}
.logo{display:block;margin-bottom:24px}h1{font-size:18px;font-weight:600;margin:0 0 8px;line-height:1.2}
p{margin:0 0 16px}.muted{color:var(--text-2);font-size:13px}
label{display:block;font-size:13px;font-weight:500;margin:16px 0 4px}
input[type=email],input[type=password],input[type=text],select{width:100%;height:40px;padding:0 12px;border:1px solid var(--control);border-radius:6px;font:inherit;color:inherit;background:var(--surface)}
input:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
fieldset{border:1px solid var(--border);border-radius:6px;margin:16px 0 0;padding:8px 12px}legend{font-size:13px;font-weight:500;padding:0 4px}
.choice{display:flex;gap:8px;align-items:flex-start;margin:8px 0}.choice label{margin:0;font-weight:400;font-size:14px}
.actions{display:flex;gap:12px;margin-top:24px;flex-wrap:wrap}
button{height:40px;padding:0 16px;border-radius:6px;font:inherit;font-weight:600;cursor:pointer;border:1px solid var(--control);background:var(--surface);color:var(--text)}
button.primary{background:var(--violet);border-color:var(--violet);color:#fff}button.primary:hover{background:var(--violet-hover)}
.alert{border-radius:6px;padding:12px;margin:0 0 16px}.alert.error{background:var(--danger-bg);color:var(--danger)}.alert.warn{background:var(--warn-bg);color:var(--warn)}
.app{background:var(--mist);border-radius:6px;padding:12px;margin:0 0 16px}.app strong{word-break:break-word}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} · Terr</title><style>${CSS}</style></head>
<body><main><div class="card"><span class="logo">${LOGO}</span>${body}</div></main></body></html>`;
}

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
const alert = (kind: "error" | "warn", text: string | undefined) => (text ? `<div class="alert ${kind}" role="alert">${esc(text)}</div>` : "");

export function errorPage(message: string): string {
  return page("Cannot connect", `<h1>This app cannot connect</h1>${alert("error", message)}<p class="muted">Close this window and try again from the app. If it keeps happening, tell the app's maker.</p>`);
}

export function messagePage(title: string, message: string): string {
  return page(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p>`);
}

export function loginPage(query: string, clientName: string, error?: string): string {
  return page(
    "Sign in",
    `<h1>Sign in to connect ${esc(clientName)}</h1>${alert("error", error)}
<form method="post" action="/oauth/login">${hidden("query", query)}
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required maxlength="320">
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024">
<label for="code">Authenticator code or recovery code</label><input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" required maxlength="32">
<div class="actions"><button class="primary" type="submit">Sign in</button></div></form>`,
  );
}

export interface ConsentView {
  query: string;
  clientName: string;
  redirectHost: string;
  tenants: { tenant_id: string; name: string; direct_writes?: boolean }[];
  canPropose: boolean;
  /** A workspace allows direct writes and the client asked for writes (D39). */
  canWriteDirectly?: boolean;
  /** Host of a metadata-document client id (D37). */
  clientHost?: string;
  /** The client asked for `mcp:admin-propose` (D21). */
  canProposeSchema?: boolean;
}

export function consentPage(v: ConsentView): string {
  const tenants =
    v.tenants.length === 1
      ? `${hidden("tenant_id", v.tenants[0]!.tenant_id)}<p>Workspace: <strong>${esc(v.tenants[0]!.name)}</strong></p>`
      : `<label for="tenant">Workspace</label><select id="tenant" name="tenant_id">${v.tenants.map((t) => `<option value="${esc(t.tenant_id)}">${esc(t.name)}</option>`).join("")}</select>`;
  const propose = v.canPropose
    ? `<div class="choice"><input type="radio" id="p-write" name="profile" value="write-propose"><label for="p-write">Read and <strong>propose</strong> changes. Nothing changes until a person approves each proposal in Terr.</label></div>`
    : "";
  const several = v.tenants.length > 1 ? " Only in workspaces whose admins allow it." : "";
  const direct = v.canWriteDirectly
    ? `<div class="choice"><input type="radio" id="p-direct" name="profile" value="write"><label for="p-direct">Read and <strong>change records directly</strong>: create and edit records at once, as you, without approval. Every change is in the audit log.${several}</label></div>`
    : "";
  const proposeSchema = v.canProposeSchema
    ? `<div class="choice"><input type="radio" id="p-schema" name="profile" value="admin-propose"><label for="p-schema">Read, propose changes, and propose <strong>new objects and fields</strong> or inactive workflow and integration drafts. Schema changes require schema admin approval. Workspace admins review drafts and activate them separately.</label></div>`
    : "";
  return page(
    "Connect an app",
    `<h1>Connect an app to Terr</h1>
<div class="app"><strong>${esc(v.clientName)}</strong><br><span class="muted">${v.clientHost ? `Published by ${esc(v.clientHost)}. ` : ""}Returns to ${esc(v.redirectHost)}. Terr has not verified this app; connect it only if you started this from it.</span></div>
<form method="post" action="/oauth/authorize">${hidden("query", v.query)}${tenants}
<fieldset><legend>It may</legend>
<div class="choice"><input type="radio" id="p-read" name="profile" value="read" checked><label for="p-read"><strong>Read</strong> what you can see in Terr, minus anything your admins keep from AI.</label></div>${propose}${direct}${proposeSchema}
</fieldset>
<fieldset><legend>Which records</legend>
<div class="choice"><input type="radio" id="s-all" name="record_scope" value="all" checked><label for="s-all">Everything you can see</label></div>
<div class="choice"><input type="radio" id="s-team" name="record_scope" value="team"><label for="s-team">Your teams' records and yours</label></div>
<div class="choice"><input type="radio" id="s-own" name="record_scope" value="own"><label for="s-own">Only records you own</label></div>
</fieldset>
<label for="expires">Connection ends</label><select id="expires" name="expires">
<option value="7">In 7 days</option><option value="30">In 30 days</option><option value="90" selected>In 90 days</option><option value="never">Only when you disconnect it</option></select>
<p class="muted">It acts as you. It can never delete, share, export, approve or change settings. You can narrow or disconnect it any time in Terr.</p>
<div class="actions"><button class="primary" type="submit" name="decision" value="allow">Allow</button><button type="submit" name="decision" value="deny">Deny</button></div></form>`,
  );
}
