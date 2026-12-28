# Terr Pages: AI-built pages, widgets and actions with live CRM data

**Milestone P is in progress** under D6 and D8. Migration 0033 and the command layer implement versioned drafts,
private sharing, publishing, placements, scoped storage and the runtime bridge. The six beta tools are opt-in.
The editor and renderer are implemented. Omy and remaining checks are tracked in [milestones.md](milestones.md).

### Organize your library

**Pages** lists published pages you can use. **Page studio** lists the pages, widgets and actions
you can manage. Both views use your own folders and favorites in this workspace.

- Use the **star** to add or remove a favorite. Open **Favorites** for a short list or **Unfiled** to find items without a folder.
- Choose **+** beside **My folders**, or **New folder** on a phone. Use the folder icon on any item to move it.
  **Select items → Move selected** handles up to 200 at once, including moves to a new folder.
- Open a folder to rename or remove it. Removal moves its contents to **Unfiled** and preserves pages,
  favorites, publishing and sharing. Each item can live in one folder and also be a favorite.
- Search a title, description, address or folder. Sort by last update or title. In Studio, filter by kind and status.
  **Drafts** includes live items with newer work. On phones, **Filters** opens these controls.
- Choose **View HTML** in Pages for the published file. In Studio it opens the latest saved version.
  **Duplicate as draft** in Studio starts an unsaved copy with its own address. Review the copied
  source and requested permissions. The original keeps its history, placements, audience and stored values.

**My saved page data** includes your folders, favorites and private page settings. Clearing this data
leaves the pages themselves intact. Each device uses the same workspace library. If two edits conflict,
the second tab refreshes so you can check the first change before trying again.

### Use Page studio

Open **Pages → New from template** or **Admin → Pages → New from template**. Search titles, objects
or commands and filter by kind. Choose **Use template** for a separate, unsaved draft or **Blank page** to
start with an empty layout.

| Kind | Templates | Editing |
|---|---|---|
| Page | Sales overview, Account directory, Task tracker, Meeting agenda, Team handbook | Visual blocks or HTML |
| Page | Deal review | HTML |
| Widget | Account brief, Contact card, Deal snapshot | HTML for a record sidebar |
| Action | Log a call, Create a follow-up | HTML for a record button. A person reviews each write. |

**Layout** supports headings, text, callouts, record counts and tables. Select an accent, reorder blocks,
pick visible fields and arrange the columns. Removing the last block using a command also removes its
read request. Text is plain and visible to every viewer. Keep private details in connected records.
**Save & preview** checks the draft and loads live data with your own access.

**View HTML** on a template, in the editor or on a live page opens the full file as text. Use **Copy HTML**
or **Download HTML**. The file includes the manifest and placeholders for live data. On a published page,
you get the published source even when a newer draft exists. In the editor, **HTML → Edit as HTML**
keeps the markup and leaves visual editing after confirmation. A layout comment in the original file
lets an unchanged download reopen as blocks. Custom markup and changed permissions stay in HTML mode.

For an existing file, open **Pages → Upload HTML**. Select a self-contained HTML file or paste markup.
Choose **Connect data**, an object and its fields.
The block goes at the end of the body, at a `<!-- terr-data -->` marker, or into the element ID you enter.
Use **Save & preview** for a private version. Preview never writes. Review the source, permissions and audience
before publishing. **Manage** controls placements, sharing and storage. Later drafts leave the published version
in place. Download HTML includes its permissions as an embedded `terr-manifest` JSON script.

A table can use `<div data-terr-object="account" data-terr-fields="name,industry"></div>`.
A record widget uses `data-terr-mode="record"`. Counts display 200+ for larger lists. Use the command returned
by the connection picker. Custom objects use `record.list` or `record.get` with the object API name.
Scripts run in an isolated interpreter with its own DOM. See [Apps](#apps) for what works and what is left out.

### Apps

An **app** is an HTML item that opens on its own screen at `/apps/<name>` (D49). **Apps** in the top navigation lists the
ones open to you, and your own work with its review status.

1. Choose **Apps → Add app**, or **Start from example**. Upload one HTML file, select an HTML file with its `.js`, `.css` and
   image files, or choose the folder that a build tool such as Vite wrote. The browser joins the files into one document.
2. **Save & preview** shows it with your own access. Script errors and `console` output appear under the preview.
3. **Send for review**. The draft stays private. If you save a newer version it leaves the queue, so an administrator only
   approves what they opened. **Take back** withdraws it.
4. An administrator opens **Admin → Apps**, checks the preview, the source and the requested commands, then publishes or
   **sends it back** with a note.

**Admin → Apps** (Manage apps) lists every app, page, widget and action with owner, status and audience. Administrators can
make an item available to selected people or to everyone who can use Pages, **block** it at once, and allow it again.

What scripts can use:

- Elements, events, forms, `innerHTML`, `classList`, `style`, `dataset`, `querySelector`, inline SVG, timers,
  `requestAnimationFrame`, `Intl` formatting and `console`.
- `<script type="module">` with `import`. Built in: `terr`, `preact`, `preact/hooks`, `htm`, `htm/preact`. Imports of `react`
  and `react-dom/client` use Preact's compatible API. Add your own file with `<script type="module" data-module="card.js">`.
- Limits per app: 64 MB of memory, 1 second without a pause per event, 5 seconds to start, 60,000 elements, 200 timers and
  512 KiB of source. These are initial defaults, not measured on customer apps.

**Data from other systems (D50).** Apps never call the internet. A page administrator opens **Admin → Apps → Connections** and
adds the service address, its key and the exact requests apps may make, such as `/orders?customer={customer}`. The app then uses:

```js
const { orders } = await terr.external("erp.orders", { customer: "C-10" });
```

- List the request in the manifest: `"connections": ["erp.orders"]`. The reviewer sees the host and which values are sent.
- Terr's server makes the call. The app never sees the key or the path. Only `GET` and JSON, up to 1 MiB and 15 seconds.
- Each value has a type: ID, number, date or free text. Prefer an ID. Free text can carry up to 100 characters of anything.
- Drafts can't call a service in preview unless the connection allows it. Turning a connection off stops every app at once.
- All apps share the connection's key. People see what the service returns, whatever rights they have in that system.
- The operator sets `TERR_INTEGRATION_KEY` to store keys, and `TERR_APP_PRIVATE_ORIGINS` for services on a private network.
  Every workspace on the server can use the listed private origins.

To store outside data as CRM records, use **Admin → Integrations** instead.

What they cannot use, by design: network requests, external files, `eval`, cookies, browser storage, canvas, frames, links to
other sites and inline event attributes. Text from a record that contains HTML is cleaned with the same list, so it can never
add a script, a handler or a request. JSX has to be compiled first. Large libraries that need a full browser may not run.

### Example HTML file

Save this as `companies.html` and choose **Upload HTML**. The table reads accounts when TerrCRM renders
the page for a signed-in viewer. Only fields that viewer can read receive values.

```html
<section class="t-stack t-card">
  <h2>Companies</h2>
  <div data-terr-object="account" data-terr-mode="list"
       data-terr-fields="name,industry" data-terr-limit="12"></div>
</section>
<script type="application/json" id="terr-manifest">
{
  "kind": "page",
  "description": "Look up companies and industries.",
  "reads": ["account.list"],
  "writes": [],
  "objects": [],
  "slots": [],
  "storage": { "user": false, "page": false, "record": false }
}
</script>
```

The [template catalog](../apps/web/src/pages/studio/catalog.ts) combines [visual layouts](../apps/web/src/pages/studio/design.ts)
and [HTML examples](../apps/web/src/pages/studio/templates.ts). **View HTML** shows the generated file for each one.

### Deploy the static renderer

Build the web app. Run `node scripts/package-pages.mjs https://crm.example.test /new/private/output` on Node 26.
Upload only the generated index.php as the root of a separate HTTPS site. Set `TERR_PAGES_ORIGIN` on the API
to the exact origin of that site. The API and the renderer must use the same build. Check the build IDs
after each update. This site holds no credentials and needs no access to the CRM database. With the variable
unset, rendering stays unavailable. Sessions live in one API process and require refresh after restart.

The implemented renderer uses a static response, a script digest and `sandbox="allow-scripts"` with an opaque
origin. The single-use token stays inside the authenticated parent. A dedicated MessageChannel transfers the
validated tree and JSON results. Guest code runs in QuickJS with memory and execution limits. **The renderer changes with D49: deploy the new static file together with the API.** See
`apps/web/e2e/pages.spec.ts` for upload, viewer refresh, isolated script, placement and confirmation tests.
Run with `PW_BROWSER=firefox` or `PW_BROWSER=webkit` to test the additional engines.
The sections below retain the original design. The deployment and bridge details above supersede the
proposed URL-based ticket and inline execution in section 7.

Related: [security-model.md](security-model.md) (D5) for permissions and sharing, AGENTS.md rules 6-7.

## 1. What it is

An AI (an MCP client such as Claude or Copilot, or Terr's own agent **Omy**) **drafts** a small piece of plain HTML:
a full page, a widget inside a CRM screen, or a button that opens a small panel. A **human publishes it**. It then
works with **live CRM data** and its own **persistent storage**, for the people it was shared with.

It started as deliberately **not** an app framework. D49 relaxes that: modules and components are available, still
inside the isolated interpreter. The stored form is one HTML file with inline script, styled
with Terr's built-in CSS kit (§7.1) so it looks native.

| Kind | Where it shows | Example | Size cap |
|---|---|---|---|
| `page` | Its own URL `https://<crm-domain>/p/<slug>` | Weekly pipeline review by stage; padel club renewal tracker | 512 KiB |
| `app` | Its own screen at `/apps/<slug>`, listed under Apps (D49) | A sales desk with search, chart and cards | 512 KiB |
| `widget` | A slot inside a CRM screen (§7.2) | "Days since last contact" badge + "Log call" button on an account | 64 KiB |
| `action` | A button on a record or list; opens a small panel | "Create renewal deal": asks 2 fields, calls `deal.create` | 64 KiB |

Size caps are initial defaults, tunable per tenant.

## 2. Principles (non-negotiable)

1. **Humans publish.** MCP clients and Omy can create and update drafts; neither can publish, place, share or delete
   (same rule as approvals). Publishing and placing are clicks in the web UI by someone with `page:approve`.
2. **The page never touches the database.** It talks only to the `terr` bridge, which runs every call through the
   command layer **as the person viewing it**: RLS, sharing, field rules and write policies all apply.
3. **The manifest is a contract.** Each version declares its kind, the commands it reads and writes, the objects it
   may be placed on, and the storage it uses. The bridge refuses anything not declared. Publishing approves all of it.
4. **Sandboxed code, no way out.** Code runs in a sandboxed iframe on a separate origin with a strict CSP: no network,
   no external resources, no CRM cookies, no top-level navigation. The bridge is the only channel.
5. **Everything is versioned and audited.** Drafts, publishes, placements, rollbacks, disables and storage writes go
   through commands, into the hash-chained audit log and the outbox.

## 3. Lifecycle

```
MCP page_create_draft / Omy omy-page-builder ──► draft v1 (owner only) ──► update ──► draft v2 ...
                                    │
             human in web UI: preview (sandbox, owner's data; widgets shown on a sample record)
                              → Publish (reviews HTML + manifest + audience)
                              → Place (widgets/actions only: object + slot, §7.2)
                                    │
               published v2 live ──► later drafts don't change it until published again
                                    │
               rollback to any earlier version · disable (kill switch) · remove placement · delete (UI only)
```
- Owner = the user the AI acts for (for Omy, the user who asked). Drafts are visible only to the owner (and admins).
- Updating a published item creates a new draft; the published version stays live until a human publishes again.
- If a new version's manifest asks for **more** than the published one (new commands, objects, storage), the publish
  screen highlights the difference.

## 4. Data model (all tenant tables with forced RLS)

| Table | Columns (main) | Notes |
|---|---|---|
| `pages` | `tenant_id, id, kind ('page' \| 'widget' \| 'action'), slug, title, description, owner_id, team_id, status (draft \| published \| disabled), published_version_id, created_at/by, updated_at/by, deleted_at` | A shareable object (D5): sharing default `private`, `record_shares` apply |
| `page_versions` | `tenant_id, id, page_id, version, html text, manifest jsonb, sha256, size_bytes, summary, created_by_principal, client_id, agent_id, created_at` | Immutable. Keep the last 50 per item (initial default) |
| `page_placements` | `tenant_id, id, page_id, object_type, slot, record_type_id (nullable), position, active, placed_by, placed_at` | Widgets and actions only. One item may be placed in several slots |
| `page_data` | `tenant_id, page_id, scope ('page' \| 'user' \| 'record'), user_id, record_id, key, value jsonb, version, updated_at, updated_by` | Unique per `(tenant_id, page_id, scope, user_id, record_id, key)`; optimistic concurrency via `version` |

- `scope = 'record'` (D8): data a widget keeps **per CRM record** (e.g. a checklist on each account). Reading or
  writing it also needs read/edit access to that record, checked by the bridge command and by RLS.
- Who sees a placed widget: people who can read the record **and** can read the widget (shared with them).

Permissions (D5 actions on object `page`): `read` (use published items shared with you), `create`/`update` (drafts),
`approve` (publish, place, rollback, disable), `share`, `delete`, `admin`. Default: `owner`/`admin` can approve;
`sales_manager` and `sales_rep` can create drafts and use; `read_only` can use.

## 5. Manifest

Stored per version, validated on save:
```json
{
  "kind": "widget",
  "description": "Days since last contact, with a Log call button",
  "objects": ["account"],
  "slots": ["record.sidebar"],
  "reads": ["account.get", "activity.list"],
  "writes": ["activity.create"],
  "storage": { "page": false, "user": false, "record": true }
}
```
- `objects` / `slots`: where a widget or action may be placed (empty for `page`). The placement screen offers only these.
- `reads`: registered `read` commands. `writes`: registered create/update commands. Never delete, share, approve,
  export, send, merge or anything not allowed over MCP (same deny-list as `CommandRegistry`).
- `storage.page`: shared key-value store for the item. `storage.user`: per viewer. `storage.record`: per CRM record
  (widgets/actions). All off unless declared.

## 6. The `terr` bridge (inside the frame)

A small script Terr injects at render time. All calls are `postMessage` RPC to the parent CRM window, which checks them
and forwards them to the API with the viewer's session.
```js
const ctx = await terr.context();   // { kind, object: "account", recordId, slot } ; for pages: { kind: "page" }
const me = await terr.viewer();     // { displayName, locale, timezone } (no email, no ids)
const acc = await terr.query("account.get", { id: ctx.recordId });
const r = await terr.run("activity.create", { type: "call", accountId: ctx.recordId }, { summary: "Logged call from widget" });
// r = { status: "executed", result } or { status: "pending_approval", proposalId }
await terr.storage.record.set("checklist", { done: ["contract"] });
const prefs = await terr.storage.user.get("filters");
terr.resize();                      // widget: report content height; the slot grows to fit (also automatic on load)
terr.toast("Call logged");          // short CRM notification, plain text only
terr.close({ refresh: true });      // action panel: close and refresh the record view
terr.open({ object: "deal", id });  // ask the CRM to open a record (parent validates)
```
Parent-side checks on every message: `event.source` is this item's iframe, the command is in the published manifest,
`recordId` in a call matches the placement context where the manifest requires it, input passes the command's zod
schema, size ≤ limits, rate limit (default 60 calls/min, burst 10, per viewer per item, like MCP).
Field rules apply; **restricted fields are never returned** in the MVP. `toast` text is length-limited and rendered as
text, never HTML.

## 7. Rendering and isolation

- The CRM shell asks the API for a **render token**: single use, valid 60 s, bound to viewer + item + version (+ record
  for widgets/actions).
- The iframe loads `https://pages.<crm-domain>/r/<token>` (a **separate origin**, also served by Caddy) with
  `sandbox="allow-scripts allow-forms"` (no `allow-same-origin`, no `allow-top-navigation`, no `allow-popups`).
- Response headers:
  `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;
  font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors https://<crm-domain>`,
  plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- Considered and rejected: `srcdoc` iframes on the CRM origin (they inherit the CRM's CSP and origin policies, which
  makes a strict separate policy harder to get right).
- Record contents reach the frame only as JSON through the bridge. Terr's own shell never inserts item or record
  content as HTML.
- **NOT VERIFIED (spike 6, milestone P):** that this sandbox + CSP blocks every exfiltration path in current Chrome,
  Safari and Firefox (fetch/XHR/WebSocket, images, CSS `url()`, form posts, navigation, `window.open`, DNS prefetch).
  Each path gets an automated browser test.
- **NOT VERIFIED:** the cost of many iframes on one record screen. Widgets load lazily (when scrolled into view); the
  number per screen is capped (§10). Measure in milestone P.

### 7.1 Built-in CSS kit (`terr.css`)
Injected inline before the item's own HTML, built from the web app's design tokens (colours, spacing, type, light and
dark). Plain class names, no JavaScript, no framework:
`t-btn` (`t-btn--primary`, `--danger`, `--small`), `t-badge`, `t-input`, `t-select`, `t-field` (label + input),
`t-table`, `t-card`, `t-stack`, `t-row`, `t-muted`, `t-stat` (number + label), `t-empty`.
A widget can be a few lines:
```html
<div class="t-stat"><span id="days">–</span><small>days since last contact</small></div>
<button class="t-btn t-btn--small" id="log">Log call</button>
```
Items may add their own inline CSS; the kit is a default, not a rule. The kit is versioned with the app; a breaking
change gets a new class prefix so published items don't break.

### 7.2 Slots (MVP)
| Slot | Kind | Notes |
|---|---|---|
| `record.sidebar` | widget | Right column of a record page; width ~320 px, height grows to content (max 600 px) |
| `record.header` | action | Button in the record header; opens a side panel (max 480 px wide) |
| `list.toolbar` | action | Button above a list; context = object + selected record ids (max 50) |
| `home` | widget | Tile on the home screen; no record context |

More slots (record tabs, related lists, deal board cards) are post-MVP.

## 8. Who can draft

### 8.1 MCP tools (profile `write-propose`, generated from the command registry)
| Tool | Command | Notes |
|---|---|---|
| `page_create_draft` | `page.create_draft` | kind, title, slug suggestion, html, manifest, one-line summary |
| `page_update_draft` | `page.update_draft` | new version from html and/or manifest |
| `page_list` | `page.list` | items the user can see, with kind and status |
| `page_get` | `page.get` | html + manifest of a version the user can see |
| `page_validate` | `page.validate` | runs the save-time checks without saving, so the AI can fix errors first |
| `page_describe_kit` | `page.describe_kit` | the CSS kit classes, slots and bridge API, so the AI writes native-looking items |

Not exposed: publish, place, rollback, disable, share, delete, and storage (storage belongs to viewers at runtime).
These tools carry `release_state: beta` until milestone P is accepted.

### 8.2 Omy agent `omy-page-builder` (D8)
**Local test coverage on 2026-12-18.** The mock-only `proposePage` step in
`apps/omy/src/agents/page-builder.ts` takes one object, selects visible field names and types,
checks up to three drafts and proposes a single create through the command layer. The tests cover
restricted fields, injected tool calls, lost permissions and unavailable or paid providers.
The live app has no Omy trigger. Principal provisioning, durable execution, editing an existing
draft and local model routing depend on milestone E. The following describes the target.

- Triggered by a user in the web UI ("make a button on accounts that logs a call"); runs as its own principal with
  role `agent_page_builder`, on behalf of that user (D5 §2.7: never more than the user).
- Tools: `page.describe_kit`, `page.create_draft`, `page.update_draft`, `page.validate`, `page.get`, and
  `describe_schema` (objects, fields, commands the user may use). No publish, place, share, delete, storage, and no
  record reads: it builds the item from the schema, not from data.
- Loop: draft → validate → fix (max 3 rounds, initial default) → hand the draft to the user for preview. Run states as
  any Omy run (`waiting_for_budget`, `failed`, …); `BudgetGuard` before every paid call.
- What reaches the model: the user's request, the schema (fields marked `restricted` left out), the kit description,
  and validation errors. **No record data.** Backends follow the Omy routing policy (Ollama in dev; Bedrock after
  verification; Mistral EU only with Juan's OK + DPA).

## 9. Save-time checks (`page.validate`)

- Size within the kind's cap (§1); HTML parses; no `<base>`, no `<iframe>`/`<object>`/`<embed>`, no `http(s)://`
  URLs in `src`, `href`, `action` or CSS `url()` (everything inline or `data:`).
- Manifest matches the schema; `kind` matches; every command exists and is allowed for items (§5); `objects` exist;
  `slots` exist and fit the kind (§7.2).
- Warning (not an error) when the HTML seems to contain CRM record data pasted in statically. Items should load data
  through the bridge so viewers only see what they are allowed to. The publish screen shows the warning.

## 10. Limits (initial defaults, tunable per tenant)

200 items per tenant · 50 versions kept per item · 8 widgets per record screen · `page_data` value ≤ 64 KiB,
≤ 5 MiB per item · bridge 60 calls/min (burst 10) per viewer per item · render tokens 60 s.

## 11. GDPR and privacy

- `page_data` with `scope = 'user'` belongs to that user: included in `dsr export`, deleted by `dsr erase`.
- `scope = 'record'` data follows its record: included when the record is exported, deleted when the record is erased.
- Page-scope data is free-form and can contain personal data typed by users: included in tenant export; the admin can
  inspect and clear it per item. Documented as a residual risk.
- No item content or storage values in logs (ids and sizes only). Omy prompts are not logged (AGENTS.md rule 10).

## 12. Tests (blocking)

| Area | Test |
|---|---|
| Publish is human-only | no publish/place/rollback/share/delete tool in any MCP profile or in `omy-page-builder` |
| Manifest enforced | a call to an undeclared command is refused by the bridge and by the API |
| Placement | a widget can be placed only on its declared objects and slots; a viewer who cannot read the record sees no widget |
| Record context | a widget cannot read or write another record than its placement context, including via `storage.record` |
| Viewer's rights | two viewers of the same item see different rows per D5; hidden fields absent; restricted never returned |
| Writes | declared write with `propose` policy returns `pending_approval`; undeclared write refused |
| Storage | page / user / record scope isolation; size limits; stale `version` gets `conflict` |
| Isolation | browser tests per exfiltration path (§7) in Chrome, Safari, Firefox; frame cannot read CRM cookies or DOM |
| Render tokens | single use, expiry, bound to viewer/item/version/record |
| Validation | each §9 rule with a failing fixture, per kind |
| Omy | no record data in the prompt (mock provider asserts); restricted fields absent from the schema it gets; stops after 3 rounds |
| Versions | draft does not change the published item; rollback restores exact sha256 |
| Audit | every draft, publish, placement, rollback, disable and storage write is in the audit chain |

## 13. Build plan

| Piece | Milestone |
|---|---|
| Tables, commands, validation, MCP tools (beta) | P (after E), using B (sharing) and C (MCP, approvals) |
| Render tokens, `pages.` origin in Caddy, bridge, CSS kit, sandbox + CSP browser tests | P |
| Slots in record, list and home screens; placement screen | P (web UI) |
| Item list, preview, publish screen with manifest diff, version history, storage admin | P (web UI) |
| `omy-page-builder` agent | P, using E (Omy runtime, LLM routing) |
| More slots, public (internet) pages, external libraries from an allow-listed CDN | post-MVP, each needs a decision |
