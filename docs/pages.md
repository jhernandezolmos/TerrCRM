# Terr Pages: AI-built HTML pages with live CRM data

Status: **design, decided in D6 (2026-12-05), part of the MVP** (milestone P, after E). Nothing is built yet.
Related: [security-model.md](security-model.md) (D5) for permissions and sharing, AGENTS.md rules 6-7.

## 1. What it is

An AI client (Claude, Copilot) uses MCP to **draft an HTML page**: a dashboard, a tracker, a form, a pipeline review. A
**human publishes it**. It then lives at a URL inside Terr (`https://<crm-domain>/p/<slug>`), works with **live CRM data**
and its own **persistent storage**, and is visible to the people it was shared with.

Examples: "weekly pipeline review with deals by stage and next steps", "padel club renewal tracker with a checklist per
account", "event sign-up board that creates tasks".

## 2. Principles (non-negotiable)

1. **Humans publish.** MCP can create and update drafts; there is no publish, share or delete tool over MCP (same rule as
   approvals). Publishing is a click in the web UI by someone with `page:approve`.
2. **The page never touches the database.** It talks only to the `terr` bridge, which runs every call through the
   command layer **as the person viewing the page**: RLS, sharing, field rules and write policies all apply.
3. **The manifest is a contract.** Each version declares the commands it reads and writes and the storage it uses. The
   bridge refuses anything not declared. Publishing approves the manifest as well as the HTML.
4. **Sandboxed code, no way out.** Page code runs in a sandboxed iframe on a separate origin with a strict CSP: no
   network, no external resources, no cookies of the CRM, no top-level navigation. The bridge is the only channel.
5. **Everything is versioned and audited.** Drafts, publishes, rollbacks, disables and storage writes go through
   commands, into the hash-chained audit log and the outbox.

## 3. Lifecycle

```
MCP page_create_draft ──► draft v1 (owner only) ──► page_update_draft ──► draft v2 ...
                                    │
                    human in web UI: preview (sandbox, owner's data) → Publish (reviews HTML + manifest + audience)
                                    │
                         published v2 at /p/<slug> ──► later drafts don't change it until published again
                                    │
                         rollback to any earlier version · disable (kill switch) · delete (UI only)
```
- Page owner = the user the AI acts for. Drafts are visible only to the owner (and admins).
- Updating a published page creates a new draft version; the published version stays live until a human publishes again.
- If a new version's manifest asks for **more** than the published one (new commands, new storage scope), the publish
  screen highlights the difference.

## 4. Data model (all tenant tables with forced RLS)

| Table | Columns (main) | Notes |
|---|---|---|
| `pages` | `tenant_id, id, slug, title, description, owner_id, team_id, status (draft \| published \| disabled), published_version_id, created_at/by, updated_at/by, deleted_at` | A shareable object (D5): sharing default `private`, `record_shares` apply |
| `page_versions` | `tenant_id, id, page_id, version, html text, manifest jsonb, sha256, size_bytes, summary, created_by_principal, client_id, agent_id, created_at` | Immutable. Keep the last 50 per page (initial default) |
| `page_data` | `tenant_id, page_id, scope ('page' \| 'user'), user_id (null for page scope), key, value jsonb, version, updated_at, updated_by` | Unique `(tenant_id, page_id, scope, user_id, key)`; optimistic concurrency via `version` |

Permissions (D5 actions on object `page`): `read` (open published pages shared with you), `create`/`update` (drafts),
`approve` (publish, rollback, disable), `share`, `delete`, `admin`. Default: `owner`/`admin` can approve;
`sales_manager` and `sales_rep` can create drafts and view; `read_only` can view.

## 5. Manifest

Stored per version, validated on save:
```json
{
  "description": "Weekly pipeline review by stage with next steps",
  "reads": ["deal.list", "deal.get", "account.get", "pipeline.get"],
  "writes": ["task.create"],
  "storage": { "page": true, "user": true }
}
```
- `reads`: registered `read` commands. `writes`: registered create/update commands. Never delete, share, approve,
  export, send, merge or anything not allowed over MCP (same deny-list as `CommandRegistry`).
- `storage.page`: shared key-value store for the page (e.g. settings, a shared checklist). `storage.user`: per-viewer
  store (e.g. "my filters"). Both off unless declared.

## 6. The `terr` bridge (inside the page)

A small script Terr injects at render time. All calls are `postMessage` RPC to the parent CRM window, which checks them
and forwards them to the API with the viewer's session.
```js
const me = await terr.viewer();                       // { displayName, locale, timezone } (no email, no ids)
const deals = await terr.query("deal.list", { stage: "proposal", limit: 50 });
const r = await terr.run("task.create", { title: "Call back", dealId }, { summary: "Follow-up task from pipeline page" });
// r = { status: "executed", result } or { status: "pending_approval", proposalId }
await terr.storage.page.set("checklist", { done: ["acme"] });
const prefs = await terr.storage.user.get("filters");
terr.open({ object: "deal", id: dealId });            // asks the CRM to open the record (parent validates)
```
Parent-side checks on every message: `event.source` is this page's iframe, the command is in the published manifest,
input passes the command's zod schema, size ≤ limits, per-page rate limit (default 60 calls/min, burst 10, like MCP).
Field rules apply; **restricted fields are never returned to pages** in the MVP.

## 7. Rendering and isolation

- The CRM shows `/p/<slug>` in its own shell (navigation, page title, "shared with", version, report button).
- The shell asks the API for a **render token**: single use, valid 60 s, bound to viewer + page + version.
- The iframe loads `https://pages.<crm-domain>/r/<token>` (a **separate origin**, also served by Caddy) with
  `sandbox="allow-scripts allow-forms"` (no `allow-same-origin`, no `allow-top-navigation`, no `allow-popups`).
- Response headers for page HTML:
  `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;
  font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://<crm-domain>`,
  plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- Considered and rejected: `srcdoc` iframes on the CRM origin (they inherit the CRM's CSP and origin policies, which
  makes a strict separate policy harder to get right).
- Record contents reach pages only as JSON through the bridge; the page decides how to render them. Terr's own shell
  never inserts page or record content as HTML.
- **NOT VERIFIED (spike in milestone P):** that this sandbox + CSP blocks every exfiltration path in current Chrome,
  Safari and Firefox (fetch/XHR/WebSocket, images, CSS `url()`, form posts, navigation, `window.open`, DNS prefetch).
  Each path gets an automated browser test.

## 8. MCP tools (profile `write-propose`, generated from the command registry)

| Tool | Command | Notes |
|---|---|---|
| `page_create_draft` | `page.create_draft` | title, slug suggestion, html, manifest, one-line summary |
| `page_update_draft` | `page.update_draft` | new version from html and/or manifest |
| `page_list` | `page.list` | pages the user can see, with status |
| `page_get` | `page.get` | html + manifest of a version the user can see |
| `page_validate` | `page.validate` | runs the save-time checks without saving, so the AI can fix errors first |

Not exposed: publish, rollback, disable, share, delete, and page storage (storage belongs to viewers at runtime).
These tools carry `release_state: beta` until milestone P is accepted.

## 9. Save-time checks (`page.validate`)

- HTML ≤ 512 KiB, parses, and contains no `<base>`, no `<iframe>`/`<object>`/`<embed>`, no `http(s)://` URLs in `src`,
  `href`, `action` or CSS `url()` (everything must be inline or `data:`).
- Manifest matches the schema; every command exists and is allowed for pages (§5).
- Warning (not an error) when the HTML seems to contain CRM record data pasted in statically. Pages should load data
  through the bridge so viewers only see what they are allowed to. The publish screen shows the warning.

## 10. Limits (initial defaults, tunable per tenant)

200 pages per tenant · 50 versions kept per page · `page_data` value ≤ 64 KiB, ≤ 5 MiB per page · bridge 60 calls/min
(burst 10) per viewer per page · render tokens 60 s.

## 11. GDPR and privacy

- `page_data` with `scope = 'user'` belongs to that user: included in `dsr export`, deleted by `dsr erase`.
- Page-scope data is free-form and can contain personal data typed by users: included in tenant export; the admin can
  inspect and clear it per page. Documented as a residual risk.
- No page content or storage values in logs (ids and sizes only).

## 12. Tests (blocking)

| Area | Test |
|---|---|
| Publish is human-only | no publish/rollback/share/delete tool in any MCP profile; Omy has none either |
| Manifest enforced | a call to an undeclared command is refused by the bridge and by the API |
| Viewer's rights | two viewers of the same page see different rows per D5; hidden fields absent; restricted never returned |
| Writes | declared write with `propose` policy returns `pending_approval`; undeclared write refused |
| Storage | page vs user scope isolation; size limits; concurrent update with a stale `version` gets `conflict` |
| Isolation | browser tests per exfiltration path (§7) in Chrome, Safari, Firefox; page cannot read CRM cookies or DOM |
| Render tokens | single use, expiry, bound to viewer/page/version |
| Validation | each §9 rule with a failing fixture |
| Versions | draft does not change the published page; rollback restores exact sha256 |
| Audit | every draft, publish, rollback, disable and storage write is in the audit chain |

## 13. Build plan

| Piece | Milestone |
|---|---|
| Tables, commands, validation, MCP tools (beta) | P (after E), using B (sharing) and C (MCP, approvals) |
| Render tokens, `pages.` origin in Caddy, bridge, sandbox + CSP browser tests | P |
| Page list, preview, publish screen with manifest diff, version history, storage admin | P (web UI) |
| Omy agents drafting pages, public (internet) pages, external libraries from an allow-listed CDN | post-MVP, each needs a decision |
