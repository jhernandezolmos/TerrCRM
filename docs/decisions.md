# Decisions log

Numbered entries (`D<n>`), newest last. A change of mind is a new entry that supersedes the old one.
Open questions sit in the table at the end, with the milestone they block. Style: skill `project-docs`.

## D1 — 2026-12-05 — Name: Terr (CRM) and Omy (agent)
- Decision (Juan): the CRM is **Terr**, its agent runtime is **Omy**. Package scope `@terr/*`, env prefix `TERR_`,
  DB roles `terr_owner / terr_app / terr_system`, GitHub repo `jhernandezolmos/TerrCRM`.
- Note: Juan's coding app (`~/CodeApp`, repo `jhernandezolmos/Terr`) is also called Terr. See open question 15.

## D2 — 2026-12-05 — Stack: Node/TypeScript
- Decision (Claude, the default in PROMPT-aws; HANDOVER-aws §11): Node/TypeScript, TypeScript ~6.0, Fastify 5, zod 4,
  Postgres 18 + pgvector, hand-reviewed SQL migrations, Vite + React, vitest. Rust stays the documented alternative
  (skills `rust-*`, `rust-axum-sqlx`).
- Consequence: confirm or switch before milestone A ends; the domain design and tests are identical either way.

## D3 — 2026-12-05 — Hosting: AWS eu-central-1 on the current credits
- Decision (Juan): AWS with the remaining credits. No AWS resource before milestone A.5 and Juan's explicit go.

## D4 — 2026-12-05 — Agent harness: AGENTS.md + shared skills
- Decision (Juan asked; Claude designed): `AGENTS.md` is the canonical rules file (`CLAUDE.md` imports it).
  Skills live in `.claude/skills/` so Claude Code and the Terr coding app both read them. Portable skills (Rust, RLS,
  MCP, LLM, secrets, docs, AWS cost, TypeScript) are linked into `~/.config/terr/skills` by `pnpm skills:sync`;
  `terr-*` skills stay repo-local. `pnpm check` validates skills against both loaders and checks doc links.

## D5 — 2026-12-05 — Access model: roles + permission sets, sharing, field rules, record types; manual sharing in the MVP
- Decision (Juan; design by Claude): Salesforce-style access model, described in `docs/security-model.md`.
  One role per user (profile) + additive permission sets; object permissions `action × object × scope` with a new
  `share` action; per-object sharing defaults (`private | team_read | tenant_read | tenant_read_write`); field rules
  (`hidden | read | edit`, most permissive wins) on top of field sensitivity; record types (picklist subsets, required
  fields, pipeline). **Manual sharing (record → user or team, read/edit, optional expiry) is part of the MVP**: data and
  RLS in milestone B, share dialog in D. Not exposed over MCP or to Omy.
- Post-MVP: automatic sharing rules (same `record_shares` table), multi-level role hierarchy, richer page layouts.
- Consequences: rows enforced twice (command layer + RLS); fields enforced in the command layer and MCP filter only
  (Postgres has no per-user column rules). RLS performance with shares is NOT VERIFIED: measure in B.
- Domain objects it applies to: `docs/domain-model.md` (D10).

## D6 — 2026-12-05 — Terr Pages: AI-drafted HTML pages with live CRM data, in the MVP
- Decision (Juan asked; design by Claude): AI clients draft HTML pages over MCP; a **human publishes** them in the web
  UI. Pages run in a sandboxed iframe on a separate origin (`pages.<crm-domain>`, strict CSP, no network) and reach
  data only through the `terr` bridge, which runs declared commands **as the viewer** (D5 applies in full). Each version
  carries a manifest (reads, writes, storage); persistent storage is `page_data` (page and per-user scope). Design:
  `docs/pages.md`. **Part of the MVP** as milestone **P**, after E.
- MCP gets draft tools only (`page_create_draft`, `page_update_draft`, `page_list`, `page_get`, `page_validate`); no
  publish, rollback, share, delete or storage tools (AGENTS.md rule 7).
- Post-MVP: Omy drafting pages (moved into the MVP by D8), public (internet) pages, external libraries from an allow-listed CDN.
- Consequences: a second origin in Caddy and DNS; the sandbox + CSP isolation is NOT VERIFIED until the browser tests in
  milestone P pass (spike 6 in `docs/spikes.md`).

## D7 — 2026-12-05 — MCP stays in Node for the MVP; Rust gateway is a later, measured migration
- Decision (Juan: "for the rust part maybe we can migrate later"): the MCP server ships in Node inside `apps/api` with
  the rest of the stack (D2). `@terr/mcp` stays transport-agnostic (catalogue, profiles, rate limits, filtering are pure
  functions over the command registry), so a **Rust MCP gateway** (rmcp + axum, skill `rust-axum-sqlx`) can later take
  over the transport and call the same command API.
- Trigger to migrate: the MCP overhead spike (spike 5) or production metrics show the Node MCP layer, not Postgres or
  the model, is the bottleneck. Numbers are NOT VERIFIED today.
- Rejected: a Rust MCP server with its own database access (a second command layer would break AGENTS.md rule 3).

## D8 — 2026-12-05 — Pages gain widgets and actions with a CSS kit; Omy can draft them (in the MVP)
- Decision (Juan: small UI buttons, "not like LWC or React apps", and Omy can create them): extends D6. Besides full
  pages, an item can be a **widget** (a slot inside a CRM screen: record sidebar, home) or an **action** (a button in a
  record header or list toolbar that opens a small panel). Still one plain HTML file, no framework or build step,
  styled with Terr's built-in CSS kit (`terr.css`). Bridge adds `context`, `resize`, `toast`, `close`; storage adds a
  per-record scope. Placing a widget/action in a slot is a human step, like publishing. Design: `docs/pages.md`.
- **Omy agent `omy-page-builder` is in the MVP** (supersedes D6's "Omy drafting is post-MVP"): drafts and validates
  items from the schema and the user's request, never from record data; cannot publish, place, share or delete.
- Consequences: new table `page_placements`, new agent role `agent_page_builder`, MCP tool `page_describe_kit`. The cost
  of several sandboxed iframes on one record screen is NOT VERIFIED: measure in milestone P (widgets load lazily,
  max 8 per screen as an initial default).

## D9 — 2026-12-05 — Terr identity and UI reference kit
- Decision (Juan): keep the lilac tile with an italic lowercase t, the upright bold terr wordmark and lilac period; preserve the italic/upright contrast. Prefer top navigation for the app.
- Material: `design/terr-app/system/` is the coding-agent reference kit: source image, vector/raster assets, JSON/CSS tokens, brand/type rules, component contracts, page patterns, implementation notes and a local visual reference.
- Scope: logo direction and top-navigation preference are user choices. Vector reconstruction, measurements and detailed token/component defaults are authored implementation guidance, not additional user approvals or a claim that the original font is identified. Earlier sidebar/Canva alternatives do not override the selected direction.
- Consequences: UI agents start with `design/terr-app/system/AGENT-GUIDE.md`. Visual artifacts do not close milestone D or authorize missing domain/backend behavior. Security and command contracts continue to govern every action.

## D10 — 2026-12-05 — Domain spec written in the repo; EN/ES/DE; 20+ users; local embeddings
- Decision (Juan): the original domain spec (`HANDOVER.md` §6-§10, `PROMPT.md`) is not available, so the milestone B spec
  is written in the repo from `reference/PLAN-COMPLETO-aws.md` §4-§7 plus D5/D6/D8: `docs/domain-model.md`. Items
  marked **[new]** there are Claude's proposals and wait for Juan's review.
- Answers (Juan): UI and Omy drafts in **English, Spanish and German**; **more than 20 users** in the first year;
  semantic search with an **open multilingual embedding model via Ollama** (no vendor).
- Consequences: translatable labels (`{en, es, de}`) on metadata, pipelines and record types; `language` on contacts
  and accounts drives Omy's draft language; full-text search uses `simple` + `unaccent`; embeddings live in their own
  table keyed by model so a model change is a re-index. Spike 7 picks the embedding model and measures its memory;
  spike 1 adds a 20+ concurrent-user load test. Whether an embedding model fits the 2 GiB host is NOT VERIFIED and may
  become a cost decision before A.5.

## D11 — 2026-12-05 — Terr is a platform: per-company configuration, starter templates, sandboxes in the MVP
- Decision (Juan: "a CRM that each company decides, like Salesforce, different sandboxes"): each company is a tenant
  that configures its own CRM (objects, fields, record types, pipelines, roles, sharing, Pages, policies) as data.
  New tenants start from versioned **starter templates**. **Configuration-only sandboxes** (separate tenants linked to
  production) and **change sets** (three-way diff, conflicts, dependency checks, risky items confirmed, human-approved,
  audited, reversible) are **in the MVP** as milestone **S** after P. Design: `docs/tenancy-and-sandboxes.md`.
- A `platform_admin` principal manages tenants and limits and cannot read tenant records. Juan's company is tenant one.
- Post-MVP: sample-data and full-copy sandboxes, self-service sign-up, billing, support access.
- Consequences: business questions in `docs/domain-model.md` become per-tenant setup; every configuration item gets a
  stable `api_name`; no sandbox, change-set or config tool over MCP or for Omy. Before a second company's data arrives
  Juan needs a DPA per customer and a sub-processor list (he becomes a GDPR processor). Hosting cost per extra tenant
  and sandbox is NOT VERIFIED.

## D12 — 2026-12-07 — Sign-in: password + authenticator app (TOTP), mandatory
- 2026-12-16 (Juan) — Show a scannable QR code during enrollment. Render the existing provisioning URI locally in the browser and keep manual key entry available.
- Decision (Juan): people sign in to the web UI with email + password and a 6-digit authenticator code (TOTP,
  RFC 6238). The authenticator is **mandatory**: a user without one must enrol it before any other access. No
  outside identity provider and no email service in the MVP.
- Design (Claude): argon2id password hashes (`@node-rs/argon2`, MIT; OWASP minimum m=19 MiB, t=2, p=1); TOTP secrets
  encrypted at rest (AES-256-GCM, key `TERR_AUTH_KEY` from `.env` / SSM); ten one-time recovery codes, hashed;
  opaque session cookie (HttpOnly, SameSite=Lax, Secure on https), only its SHA-256 stored; Origin check on every
  auth POST; lockout after repeated failures; same answer for unknown email and wrong password. Auth tables are
  readable only by `terr_system`; `terr_app` cannot see password hashes or secrets. New users arrive by a one-time
  invite link (operator CLI now, admin command in B). Password reset = a new invite (no mail in the MVP).
- Later: passkeys as a second method, sign-in with Microsoft/Google per tenant, breached-password checks.
- Consequences: session lifetimes and lockout thresholds are initial defaults, not measured; MCP clients keep using
  OAuth (milestone C), whose login page reuses this sign-in.

## D13 — 2026-12-07 — Webhook delivery on our own table; pg-boss deferred to generic jobs; SSRF guard
- Decision (Claude, accepted by Juan 2026-12-12): webhooks run outbox → `webhook_deliveries` → signed POST, drained by
  the worker with `for update skip locked` and a lease, instead of pg-boss. Reasons: deliveries are tenant data
  (forced RLS, a delivery log admins can see later), the fan-out commits with the outbox in one transaction
  (exactly once), and pg-boss would need DDL rights at runtime for its queue partitions. **pg-boss** (in the
  specified stack) arrives with the first generic background jobs (Omy runs, imports, embeddings).
- Delivery: HMAC-SHA256 over `timestamp.body` (existing `signWebhook`), `Terr-Webhook-Id` = the outbox event id
  (stable across retries, for the receiver's replay cache), 10 s timeout, no redirects, response bodies never stored.
  Retries 30 s doubling to 6 h, dead after 10 attempts; `http://`, bad URLs, disabled endpoints and unreadable
  secrets are dead at once. All are initial defaults, not measured.
- **SSRF guard**: destinations must resolve to public addresses (no loopback, private, link-local incl. the EC2
  metadata address, CGNAT, NAT64, multicast), checked inside the socket's DNS lookup so the checked address is the
  connected one. `TERR_WEBHOOK_ALLOW_PRIVATE=true` only for local development.
- Endpoint secrets are sealed with `TERR_WEBHOOK_KEY` (AES-256-GCM, bound to tenant + endpoint).

## D14 — 2026-12-07 — Accounts and contacts: field list, required owner, repeatable emails, several companies
- Decision (Juan, asked before B2): (1) accounts get the **full field list** of domain-model §4.1; (2) every
  account and contact has an **owner** (`owner_id not null`; the creator by default); (3) contact **emails may
  repeat** within a tenant (no unique index; the B7 duplicate check flags them); (4) a contact can work at
  **several companies** via `account_contacts`, with one primary mirrored in `contacts.account_id`.
- Built in B2 (migration 0007, `packages/domain`). Also from B2 (Claude, accepted by Juan 2026-12-12): soft delete and restore need
  `delete` and, like `share`/`admin`/`approve`, are human-only (refused for agents and over MCP); every update,
  delete and restore carries the `version` the caller saw and a stale one is `conflict`.

## D15 — 2026-12-07 — Deals: account required, stage rules, stage history, buying committee
- Decision (Juan, asked before B3): every deal belongs to an **account**, and an account with open deals cannot be
  deleted; stages may list **required fields** and **stale-deal days** (`rotting_days`); every stage change is
  recorded in **`deal_stage_history`**; deals list their **buying committee** (`deal_contacts` with role
  `decision_maker | champion | user | other`).
- Built in B3 (migration 0008). Also from B3 (Claude, accepted by Juan 2026-12-12): status, default probability, required fields and
  the history are enforced by database triggers, so no write path skips them; the history trigger and the open-deals
  guard run as the owner role, tenant-scoped, because the caller may not see every deal (the guard reveals only
  yes/no). Pipelines and stages are configuration: listed with `pipeline:read` (added to `sales_rep`), changed with
  `pipeline:admin` (human-only). Moving a deal to another pipeline is not supported yet.

## D16 — 2026-12-07 — Activities and tasks: linked to several records, visible through any link, three types
- Decision (Juan, asked before B4): an activity or task can be **linked to several records** (account, contact,
  deal); whoever can see **any linked record** sees it; MVP activity types are **note, call, meeting** only
  (`email_log` and `research_note` are out of the MVP).
- Built in B4 (migration 0009). Also from B4 (Claude, accepted by Juan 2026-12-12): seeing an activity is not editing it (edits follow
  the author's owner/scope rules); a task's assignee may see and work the task; an unlinked item is visible only to
  its owner and read-all roles; Omy creates drafts directly (`activity.create_draft`, `auto`) and only a person
  completes one; link visibility is checked per row (performance NOT VERIFIED until B11).
- Open for milestone E: `omy-researcher` was to write `research_note` activities with sources; without that type it
  needs another home for its output (for example a `note` plus a sources field). Ask Juan before E.

## D17 — 2026-12-07 — Custom fields: type changes convert values, 200/50 limits, translatable labels, one GIN index
- Decision (Juan, asked before B5): an admin **may change a field's type** once it has values: Terr converts every
  existing value in the tenant and refuses (changing nothing) when any value cannot be converted; **limits** start at
  200 custom fields per object and 50 custom objects per tenant (initial defaults, not measured); labels of objects,
  fields and picklist options are **translatable** (`{"en", "es", "de"}`); custom values get **one GIN index** per
  table, per-field indexes only when a measured query needs one.
- Built in B5a (migration 0010). Also from B5a (Claude, accepted by Juan 2026-12-12): value shapes per type (see
  `packages/domain/src/custom-fields.ts`); a conversion bumps the version of every converted record so edits based on
  the old value conflict; conversion runs as the owner role (every row of the tenant, whoever can see them) and only
  for `schema:admin`; metadata is readable by every member and writable only with `schema:admin`; `sales_rep` gains
  `schema:read:all`; making a field required, or removing a picklist option, does not touch existing records (they
  are checked when that field is next written). Deleting a field is not built yet.

## D18 — 2026-12-07 — Record types as built (B5b)
- Context: record types were decided in D5 (`docs/security-model.md` §2.6); B5b built them (migration 0011). These are
  the choices made while building them (Claude, accepted by Juan 2026-12-12).
- A type has an `api_name` and a translatable `label` (D17), `active`, `picklist_values` (custom picklist field →
  allowed values, a subset of the field's options) and `required_fields` (standard columns or custom fields); a deal
  type may fix a `pipeline_id`. Only `schema:admin` defines or assigns types; every member can read them (forms).
- Assignments go to roles or permission sets, each with at most one default per object. A new record gets the type
  asked for (must be active, of the object, and assigned to the caller's role or one of their sets; tenant admins may
  use any type), else the caller's default (role default before set defaults), else none. `record_type_id: null`
  creates a record without a type.
- Rules apply to every writer (UI, REST, MCP proposals, Omy) on create, update and deal stage changes. Like D17,
  tightening a type does not touch existing records: a write is checked on the fields it touches; a create or a type
  change is checked in full.
- Deviation from §2.6: changing a deal's type to one with another pipeline is **refused** for now (moving deals
  between pipelines is not built), rather than moving the deal. A deal of a type with a pipeline lands in that pipeline.
- A trigger also refuses, in the database, a type that belongs to another object.

## D19 — 2026-12-07 — Custom objects: admins only until granted, activities on custom records
- Decision (Juan, asked before B5c): a new custom object is usable by **tenant admins only** until an admin adds it
  to a role or permission set (agent roles too: Omy cannot touch it until granted); **activities and tasks can be
  linked to custom records**, and are visible through them as through accounts, contacts and deals (D16).
- Built in B5c (migration 0012). Also from B5c (Claude, accepted by Juan 2026-12-12):
  - Records of every custom object live in one table, `records`, keyed by the object's `api_name` (`object_type`)
    rather than `object_id` (docs/domain-model.md §5 said `object_id`): permissions, field rules and shares already
    name objects by api_name, which therefore never changes. Records have `name`, owner, team, record type and
    custom values; every RLS helper filters `records` by object so a record is never checked under another object's
    permissions.
  - Commands are generic, `record.create|update|get|list|delete|restore|share|unshare|link|unlink|links`, with
    `object` in the input; the command layer takes RBAC, field rules, proposals, audit and events from that object
    (`CommandDefinition.objectTypeOf`), so a `record:*` permission grants nothing. Events are `<object>.<kind>`.
  - Admin commands `object.create|update|list`; reserved names (standard objects, command namespaces and likely
    future standard objects such as lead, product, quote) are refused; each object has its own sharing default.
  - `record_links` relate two records when at least one is custom, with a `relation` name; a link is visible when
    both records are, and written by whoever may edit the `from` record and see the other.
  - Deleting a custom object (or a custom field) is not built yet.

## D20 — 2026-12-07 — Languages: user and tenant settings, fallback user → tenant → English, tenant language required
- Decision (Juan, asked before B6): `users.locale` + `users.timezone` and `tenants.default_locale` +
  `tenants.default_currency` as proposed in domain-model §7; labels fall back **user → tenant default → English**
  (then any language); every label written must include the **tenant's default language** (English optional);
  the interface offers **en, es, de** only (record data such as a contact's `language` takes any ISO code).
- Built in B6 (migration 0013). Also from B6 (Claude, accepted by Juan 2026-12-12):
  - The tenant-language rule applies when a label is written (objects, fields and picklist options, pipelines,
    stages, record types); changing the tenant's language does not touch existing labels, which keep working
    through the fallback.
  - `user.set_preferences` changes only the caller's own row (a new restrictive policy; 0001 let a member update any
    member it could see, and every column: now only `locale` and `timezone`). Every human default role gains
    `profile:update:own`; agent roles do not, so Omy cannot change preferences.
  - `tenant.update_settings` is tenant-admin only (human-only `admin`, plus an RLS backstop); `tenant.settings` is
    readable with `schema:read`.
  - A user without a time zone means UTC; there is no tenant time zone. Deals with an amount and no currency take
    the pipeline's currency, else the tenant's default.
  - Metadata lists (`object.list`, `field.list` with option labels, `pipeline.list` with stages, `record_type.list`)
    add `display_label` in the caller's language; `app.label(label, locale)` does the same in SQL.
  - `draftLanguage()` gives Omy's draft language: contact, else the given account or the contact's primary
    company, else the user's interface language; only records the caller can see count.

## D21 — 2026-12-07 — Agents may propose schema changes; a human schema admin approves
- Decision (Juan, during B7): AI agents (Omy, MCP clients such as Claude or Copilot) may **propose** new or changed
  custom objects, fields (picklist values included) and record types, the way an assistant adds columns to a list.
  Each call becomes a proposal; only a human with `schema:admin` approves it, and approval runs the normal command.
  Agents never apply schema changes directly.
- Unchanged: sharing, permissions, roles, field rules and deletes stay human-only (AGENTS.md rules 5, 6, 7); no
  approve tool anywhere; restricted fields never exposed.
- Supersedes domain-model §5 "proposing custom fields over MCP is post-MVP" and the §11 row "not available to MCP or
  Omy" for objects, fields and record types (pipelines and stages stay admin-only for now).
- Built in C6 (D36). Original plan: in milestone C with the MCP transport, as an `admin-propose` MCP profile and an
  agent-role permission; the command layer then lets schema commands through for agents only as proposals (today
  `admin` is human-only, so the executor refuses them). A CLI `deploy` of config bundles (humans, CI) comes with B10.

## D22 — 2026-12-07 — Duplicates stop the create until confirmed; imports fill empty fields; 50k rows / 20 MiB
- Decision (Juan, asked before B7): a create that looks like a duplicate (contacts: same normalised email;
  accounts: same normalised domain, or same normalised name) is **refused with the matching ids** and repeated with
  `confirm_duplicate: true`; for Omy the check runs when the approved proposal executes. In a CSV import, a row
  without an external id that matches an existing record **fills only that record's empty fields**. Import limits
  start at **50,000 rows and 20 MiB** per file (initial defaults, not measured; B11 may change them).
- Built in B7a (migration 0014). Also from B7a (Claude, accepted by Juan 2026-12-12):
  - Matches the caller cannot see are **counted, not identified** (`hidden: n`), so a rep learns a colleague already
    has the account without seeing which; records shared with the caller are identified. The check runs as the
    owner role for that reason (verified by hand with a non-superuser owner).
  - Names compare lower-cased, trimmed, inner spaces collapsed; no accent folding or legal-suffix stripping
    ("ACME Corp" ≠ "ACME Corporation"). Updates are not checked, only creates (and imports).
  - `account.duplicates` / `contact.duplicates` check before creating (forms, import dry run).

## D23 — 2026-12-07 — CSV import as background jobs run as the importing person (B7b, Claude, accepted by Juan 2026-12-12)
- Built in B7b (migration 0015) on top of D22. `import.save_mapping` / `import.mappings` (per object, shared in the
  tenant, changed only by their author), `import.preview` (dry run), `import.run` (repeats a finished preview, once),
  `import.status`, `import.errors_csv`, `import.discard`. Accounts, contacts and custom objects.
- Import commands are **human-only** (new `humanOnly` flag: refused for agents, MCP-limited tokens and Omy, and
  never registered as MCP tools). The worker claims jobs as `terr_system` and works each row **as the person who
  started it** (`terr_app`, RLS, their permissions at run time) through the normal record commands, so validation,
  field rules, record types, duplicates, audit and events all apply. A person sees only their own imports.
- The **preview runs every row in one transaction that is rolled back**, so it reports exactly what the run will do,
  including rows that depend on earlier rows of the same file. A run commits in batches of 500 rows (initial
  default, not measured); every row has its own savepoint, so a bad row never spoils the rest.
- Rows: an `external_id` (with the mapping's `source`) updates what changed or skips as unchanged; otherwise the D22
  duplicate rules fill only empty fields; otherwise create. Several matches, or only hidden ones, are row errors.
  Contacts may name their account by `account_external_id`. Values are coerced from text (numbers, EN/ES/DE yes/no,
  `;`-separated multi-picklists); the command still validates them. `,` or `;` delimiters, quotes, BOM.
- Personal data: the audit log keeps the file's name, size and SHA-256, never its rows. The file is cleared when its
  run finishes; `import.discard` clears the file and the errors CSV earlier. The per-row report keeps row numbers,
  actions, ids and messages only.
- The worker needs `TERR_DATABASE_URL` (terr_app) as well as its system URL; without it imports stay queued.

## D24 — 2026-12-07 — One HTTP route for every command (B7c, Claude, accepted by Juan 2026-12-12)
- Gap found while finishing B: the HTTP API had only health and sign-in routes. `POST /api/commands/<name>` runs any
  registered command with the JSON body as input, as the signed-in person (session cookie, D12) in their active
  tenant, in one transaction through `executeCommand` (rule 3). `GET /api/commands` lists names, kinds, objects,
  `human_only` and JSON Schemas of the inputs (generated from the zod schemas), for the UI and scripts.
- Statuses: 200 executed · 202 pending approval · 400 invalid · 401 not signed in, no active tenant or no longer a
  member · 403 not allowed or another origin (CSRF) · 404 unknown command or record · 409 conflict · 413 · 429.
- Limits (initial defaults, not measured): 600 calls a minute per person, burst 60; JSON bodies up to 1 MiB, except
  `import.preview` (the CSV upload, up to 41 MiB of JSON for a 20 MiB file). Responses are `no-store`; errors log
  no values. One route per command instead of REST resources: the registry stays the single contract, and the
  generated schemas document it. Resource-style URLs can be added later as thin aliases if a client needs them.

## D25 — 2026-12-07 — Search: full text in weight groups; semantic search built, off until spike 7 (B8)
- Juan (2026-12-07): build semantic search now, switched off until spike 7 picks the model. Claude, accepted by Juan 2026-12-12:
- **Full text** (migration 0016): a generated `search` tsvector on accounts, contacts, deals, activities and custom
  records, `simple` configuration over `unaccent` + lower-case text, GIN indexes. `<object>.search` (and
  `record.search` for custom objects): every term must match as a prefix, best rank first, at most 50 results
  (initial default), only rows the caller can read. Emails and domains are also indexed by their parts.
- Fields sit in **weight groups** (A names; B email, domain, activity body; C phones). A search drops every group
  holding a field the caller may not see, so a hidden field can never be probed through search. Custom field values
  are not in the full-text index yet.
- **Semantic** (activities: notes, calls, meetings): `embeddings` table per model (`vector` without a fixed size,
  one HNSW index per model once spike 7 fixes the size); the worker embeds done activities (subject + body, first
  8,000 characters, initial default), re-embeds changed text, drops vectors of deleted activities, drafts and
  tenants that switch it off. Restricted fields are never embedded. RLS shows a vector only with its activity.
  `activity.semantic_search` needs the tenant switch (`tenant.update_settings { semantic_search }`, admins), an
  embedder on the deployment, and a caller who can see subjects and bodies.
- Embedders live in `@terr/llm`: a deterministic mock (CI, dev) and Ollama's OpenAI-compatible `/embeddings`;
  nothing names a model (configuration: `TERR_EMBEDDINGS=mock|ollama`, `TERR_EMBEDDINGS_URL`,
  `TERR_EMBEDDINGS_MODEL`). Vendor or paid embedders are refused in code until Juan's OK (rules 9, 12).
- To embed in the background the worker (`terr_system`) may read activity `subject` and `body` (column grants),
  only for tenants with semantic search on, plus field metadata (sensitivity).

## D26 — 2026-12-07 — GDPR export and erase; audit entries chain over a digest of their data (B9)
- Juan (2026-12-07): erase deletes what is only the person's and unlinks what is shared. Claude, accepted by Juan 2026-12-12:
- **Audit hash version 2**: each new entry's hash covers a SHA-256 of its canonical data instead of the data, and the
  digest is stored (`data_sha256`). Redacting an entry sets `data` to null and `redacted_at`; `audit.verify` checks
  the chain, and the data against its digest wherever it is still present. Entries written before 0017 stay
  version 1 (they verify as before and cannot be redacted; the erase reports how many it had to leave). Triggers
  make audit_log append-only for every role, superusers included: redaction is the only update, deletes never.
- **`dsr.export`** (needs `contact:export`, people only): the contact, its accounts, deals, linked activities and
  tasks, record links, shares and processing history (who did what, when; never the logged data), as
  `terr.dsr.v1` JSON. Field rules apply, so admins run it for a data subject. Audited with counts only; no event.
- **`dsr.erase`** (tenant admins, people only, `confirm: true`): runs `app.dsr_erase_contact` as the owner role in the
  caller's tenant. Deletes the contact, activities and tasks linked only to them (and their vectors and shares),
  removes their links from shared ones, account and deal memberships, shares and record links; redacts every audit
  entry, outbox event and webhook delivery whose data mentions their id or a deleted record's id, and the arguments,
  snapshot and summary of proposals that do (pending ones expire). Emits `contact.erased` with the id and counts only.
- Not covered (documented, not built): text in *shared* activities that mentions the person by name stays (a person
  edits it); webhook payloads already delivered are the receiver's copy; CSV error files are cleared by their
  owner or with the import's file; backups age out with the backup retention.
- Gap closed: `audit.verify` command (tenant admins).

## D27 — 2026-12-07 — Config bundles, starter templates and the platform operator (B10)
- Juan (2026-12-07): tenant one starts from `clubs-memberships`. Claude, accepted by Juan 2026-12-12:
- **Bundle** (`terr.config` format 1): custom objects, custom fields (standard and custom objects), pipelines with
  stages, record types with their role assignments, and for comparison the roles and permission sets with their items
  and field rules plus the standard objects' sharing defaults. Keyed by `api_name`, canonical JSON, SHA-256 hash; no
  ids, records, users, secrets or tokens.
- **`config.export`** (tenant admins, people only): the bundle and its hash; audited with the hash only.
  **`config.apply`** (tenant admins, people only): optional `expected_hash` (a changed tenant gives `conflict`),
  a `before_apply` snapshot in `config_snapshots`, then creates and updates by `api_name` through the normal admin
  commands, run nested in the same transaction so each one is checked and audited on its own. It never deletes
  (removals are change sets, milestone S). Roles, field rules and sharing defaults are compared and listed in
  `not_applied`; there are no admin commands for them yet. Emits `tenant.config_applied`.
- **Starter templates** live in `packages/domain/templates/<name>.json` (name, version, description, bundle):
  `blank`, `b2b-sales`, `clubs-memberships`. All three are DRAFTS for Juan's review. `b2b-sales` has no lost
  reasons or industries yet (lost reasons are free text on deals today).
- **Tenancy columns** (migration 0018): `kind`, `parent_tenant_id` (sandboxes only), `status`
  (`active` / `suspended` / `deleting`), `template`, `template_version`. A suspended tenant is read-only for everyone
  in it: `loadActor` sets `readOnly` and the executor refuses every command that is not a read; MCP is switched off.
- **Platform operator**: people in `platform_admins` (the first grant bootstraps, then only an operator grants).
  `packages/db` `platform.ts` and the `tenant` CLI (`pnpm --filter @terr/api tenant ...`): templates, admin-grant,
  create (invites the owner, seeds the default roles through `app.seed_tenant`, applies the template in the owner's
  name with client `platform:tenant-create`, prints the invite link once), suspend, resume, limit, list. Every action
  goes to `platform_events`. All of it runs as `terr_system`, which has no grant on tenant record tables.
- **Limits** (`tenant_limits`): users is enforced by a trigger on memberships (error 54000). custom_objects keeps its
  fixed 50 for now; storage_mb, mcp_calls_per_minute, llm_tokens_per_month, sandboxes and pages are stored for the
  milestones that use them. No default values (NOT VERIFIED against the host).
- Not built: kill switches, tenant export and delete, support access (post-MVP or later milestones).

## D28 — 2026-12-07 — Members: tenant admins invite, change and remove people; task.complete (gaps, Claude, accepted by Juan 2026-12-12)
- D12 promised an admin invite command in B. `member.list`, `member.invite`, `member.set_role` (role and teams),
  `member.remove`: tenant admins, people only, never MCP or Omy. Roles are the tenant's role permission sets; agent
  roles are refused for people. Only an owner makes or removes an owner, and a tenant always keeps one. The users
  limit (D27) applies. Removing a person keeps their records (owner id unchanged) for an admin to reassign.
- **Invite links only for new people.** `AuthService.inviteToTenant` creates the account and a one-time link when the
  email is new; for an existing account it only adds the membership and returns no link. Otherwise a tenant admin
  could get a link that sets the password of someone else's account. Resets stay with the operator's invite (D12).
  The link is returned to the admin once and never written to the audit log or the event (only user id, role, teams).
- `task.complete` (domain-model.md §7): the same rules as `task.set_status` to `done`.
- D16's `research_note` question stays open for milestone E (not needed for B); domain-model.md now says so.

## D29 — 2026-12-08 — Access checks once per query; search through the index first (B11, Claude, accepted by Juan 2026-12-12)
- **Found in B11** (docs/spikes.md): read policies called `app.sharing_default()` and `app.has_share()` on every row,
  each running its own query (about 50 µs per row), and full-text search never used its index under forced RLS
  because `@@` is not leakproof, so Postgres checked access on every row first.
- **Migration 0019:** the read policies of accounts, contacts, deals, activities and tasks keep exactly the D5 rules
  but evaluate the caller's context once per query (scalar sub-selects become InitPlans; manual shares one hashed
  `id in (...)`). `app.record_visible` (link visibility) uses static primary-key lookups for the standard objects.
  The link policies themselves stay function-based: sub-selects there make activities and their links recursive.
  Custom records (`records`) keep `app.can_read` per row; their volumes are not measured.
- **Search:** `app.search_candidates` (owner-run, tenant-scoped) returns the newest 2,000 matching ids by index; the
  command then reads those under the caller's RLS and field rules and ranks them. It returns ids, never content,
  and only to the command layer. Results carry `truncated: true` when more records matched than were checked;
  a narrower search finds the rest. The 2,000 is an initial value (NOT VERIFIED on the host).
- Result: every list, lookup, timeline and contact/account search 4-18 ms p95 at the design targets; the two
  extreme cases under 0.5 s.

## D30 — 2026-12-08 — Post-quantum cryptography is a requirement (Juan)
- Juan (2026-12-08): "We need post quantum cryptography enabled." Inventory and plan (Claude, accepted by Juan 2026-12-12):
- **In transit (the real risk: traffic recorded now, decrypted later):** TLS 1.3 with the hybrid key exchange
  X25519MLKEM768 on every external connection.
  - Browser / MCP clients → Caddy 2.11 (`compose.yaml`). Go's TLS offers X25519MLKEM768 by default in recent
    versions; whether our image negotiates it is NOT VERIFIED. Check in spike 1 with an OpenSSL 3.5+ client
    (`openssl s_client -groups X25519MLKEM768`) and, if needed, pin it in the Caddyfile. Keeping TLS on our own box
    (router port + Caddy, not a TLS-terminating tunnel) keeps this choice in our hands.
  - Node outbound (webhooks, LLM providers): needs OpenSSL 3.5+ in the Node 26 image (NOT VERIFIED; the Mac's Node 22
    has OpenSSL 3.0, which has no ML-KEM). Receivers that cannot do hybrid key exchange fall back to classical TLS:
    record which.
  - SSH to the mini PC: OpenSSH's hybrid key exchange (sntrup761x25519 or mlkem768x25519); check `ssh -Q kex` and the
    server's config on the box (NOT VERIFIED).
  - Postgres stays on the internal Docker network (no external TLS hop).
- **Signatures:** none in Terr today. Milestone C (OAuth): use opaque random access and refresh tokens stored as
  hashes, so nothing depends on a classical signature. If JWTs or a JWKS become unavoidable (e.g. for a client),
  ML-DSA for JOSE is not broadly supported yet: decide then, and record it here.
- **Symmetric and hashes (already fine against known quantum attacks):** AES-256-GCM sealing (`core/crypto/seal.ts`),
  HMAC-SHA256 webhook signatures, SHA-256 audit chain, argon2id passwords. TOTP uses HMAC-SHA1 as RFC 6238
  authenticator apps expect; a short-lived MAC, not a quantum concern.
- Proof goes in docs/spikes.md (spike 1) and the C acceptance notes; nothing goes public before the TLS check passes.
- **Added 2026-12-08 (Juan),** after Anthropic research (30 Nov) on a theoretical, impractical quantum attack on the
  lattice math behind ML-KEM / ML-DSA, and an Anthropic + OpenAI statement (5 Dec) urging a faster move to
  post-quantum crypto (as reported by Juan; not re-checked here). The hybrid key exchange and hashed opaque tokens
  above already follow that advice (two kinds of math; no dependence on ML-DSA).
  - **Crypto agility:** TLS key-exchange groups and SSH algorithms live in configuration (Caddyfile, Node TLS
    options from the environment, sshd_config), never in code, so they can change in one deploy if ML-KEM weakens.
  - **Strongest level where it is cheap:** prefer an ML-KEM-1024 hybrid (e.g. SecP384r1MLKEM1024) when both sides
    support it; X25519MLKEM768 stays the default. Whether Caddy 2.11 and Node 26 offer the 1024 groups is
    NOT VERIFIED: spike 1 checks it.

## D31 — 2026-12-08 — AI egress policy: admins decide what leaves through MCP, the API and Omy
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- Juan (2026-12-08): tenant admins limit which fields and records AI clients reach over MCP or the API; people in the
  UI keep seeing what their role allows. New objects and fields are **allowed by default** (Juan). The rest of the
  design is Claude's proposal, accepted by Juan (2026-12-11).
- **Channels.** `ui` = a person's browser session. `external` = an MCP OAuth token, an API token for an integration,
  and anything Omy sends to an LLM. Every rule below applies to `external` only and only ever removes access:
  effective = (user's rights) ∩ tenant AI policy ∩ connection profile ∩ field sensitivity (security-model.md §2.7).
- **Tenant AI policy** (tenant admins, people only, set in the UI, never over MCP or by Omy; audited):
  - Objects: which objects AI may read, and which it may propose changes to. Default: **allowed** (Juan,
    2026-12-08); an admin switches an object off for AI.
  - Fields: per field `ai_access` = `none` / `read` (generalises today's `mcp_exposed`; standard fields too).
    Default for new fields: `read` (Juan, 2026-12-08). Unchanged on top: `restricted` fields never reach AI, and
    `personal` fields only when the tenant opted in (security-model.md §2.5).
  - Records: an `ai_excluded` flag people set on a record in the UI, and record types marked "never to AI" (e.g.
    contacts with health or legal notes). Activities and tasks linked to an excluded record are excluded too.
- **Connection profile** (per OAuth client or API token, optional): narrows further (objects, read or propose, own /
  team / all scope, expiry). It can never widen the tenant policy. Revocable at any time.
- **Self-hosting:** a deployment-wide ceiling in configuration (e.g. allowed objects and "personal fields never to
  AI") that no tenant setting can exceed, for operators who host Terr for others.
- **Enforcement, three layers:**
  1. MCP catalogue: `tools/list` shows only the tools the token's policy allows (the MCP spec allows the list to
     vary by the authorization presented, not per connection); `tools/call` checks again.
  2. Command layer: with `actor.channel = external`, field and record filters on every read path: get, list,
     search, timelines, linked records, proposal snapshots, duplicate counts and error messages.
  3. RLS backstop: an `app.channel` setting; read policies hide `ai_excluded` rows and excluded record types when
     the channel is external, so an app bug cannot leak them.
- **OAuth (milestone C):** a few coarse scopes (`terr:read`, `terr:propose`); the fine-grained policy is server-side,
  as the MCP security guidance says scopes alone are not enough. Opaque tokens (D30), audience-checked; per-client
  consent; every external read audited with client id and record ids (no content).
- **Fronting other systems (post-MVP):** a Terr-run MCP gateway to e.g. Salesforce would hold its own credential
  (the MCP spec forbids passing the client's token through) and apply the same allow-list before data leaves.
- Research notes: MCP spec 2026-07-28 (no protocol-level data control; scope challenges; per-token tool lists;
  no token passthrough). Salesforce: official docs could not be read automatically; what is known is in the chat
  answer of 2026-12-08 and stays NOT VERIFIED.
- Build in milestone C with the MCP server; acceptance: an allowed field/record reaches MCP, a disallowed one never
  does through any tool, search, timeline, snapshot or error, and the UI still shows both.
- **Built 2026-12-08 (C2):** migration 0020 (`ai_object_policies`, `ai_field_blocks`, `tenant_ai_settings`,
  `ai_exclusions`, `record_types.ai_excluded`; GUCs `app.channel` and `app.ai_denied`; restrictive RLS policies on
  accounts, contacts, deals, records, activities and tasks, which also hide activities and tasks linked to anything
  excluded). `can` and `fieldAccess` in @terr/core apply the policy for `agent`, `oauth_client` and `api_token`
  actors, so every read path that already filters fields follows it; `buildCatalogue` hides the tools. Commands
  `ai_policy.get/set_object/set_field/set_personal_data/set_record_type` (admins) and `ai_exclusion.set` (anyone
  who may update the record), all people only. Tests: `packages/domain/test/ai-policy.int.test.ts`,
  `packages/core/test/access.test.ts`, `packages/mcp/test/mcp.test.ts`.
- **Still to build:** ~~connection profiles per OAuth client or API token~~ (built, D35);
  the self-hosting ceiling; auditing every external read; the policy in config bundles (D27). `mcp_exposed` on
  objects and fields predates D31 and is not used for enforcement; drop or migrate it when the MCP server lands.
  Link rows (`activity_links`, `record_links`, ...) still show an excluded record's id, never its content.
  The UI-channel cost of the new policies was not re-measured against the B11 volumes (NOT VERIFIED; expected
  one constant check per query).

## D32 — 2026-12-08 — Human approvals of agent proposals (C1)
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- Commands `proposal.list`, `proposal.get`, `proposal.approve`, `proposal.reject`: people only (`humanOnly`), never
  over MCP or by Omy (AGENTS.md rule 6). Claude's design, accepted by Juan (2026-12-11).
- **Who decides:** `<object>:approve` with a scope that covers the record: `all`; `team` = the record's team is one of
  mine; `own` = I own it. The record must also be visible to the approver (RLS). A proposed create (no record yet) is
  decided by the person it was made for, or with team scope by a teammate. The person a proposal was made for always
  sees it in their list, even without the right to decide.
- **Edits:** approvers may change only the proposed fields (custom fields key by key); never `id`, `version`, `object`.
- **Conflicts:** the field snapshot taken at proposal time is compared with the record now; any difference (or a
  deleted record) marks the proposal `conflict` with `changed_fields` and nothing runs. A stale `version` caught by
  the command itself is also `conflict`.
- **Running:** the command runs nested in the same transaction **as the approver**, with every check, behind a
  savepoint; the audit entry names the approver plus the proposal, agent and client (`CommandContext.run(..., as)`).
  `forbidden` for this approver leaves the proposal pending for someone else; other errors mark it `failed` with the
  message as feedback. Expired proposals become `expired` when someone tries to decide them (the worker also expires).
- `proposal.get` hides fields the approver may not see (field rules and sensitivity) and lists them in `hidden_fields`.
- Event `proposal.decided` carries only `{id, status}`.

## D33 — 2026-12-10 — MCP over Streamable HTTP with personal access tokens (C3)
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- `/mcp` serves the MCP tools over Streamable HTTP, **stateless**: one JSON-RPC message per POST, one JSON answer
  (the transport allows `application/json`); no server-sent events, no sessions (GET and DELETE answer 405), no
  batches. Methods: `initialize` (versions 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26; unknown -> newest),
  `ping`, `tools/list`, `tools/call`; tools only (no resources, prompts or sampling). A hand-written handler in
  `@terr/mcp` (`handleMcpMessage`, about 120 lines, unit-tested) instead of the SDK: the surface is this small and
  stays under our control. Claude's design, accepted by Juan (2026-12-11).
- **Who calls:** a bearer token. Until the OAuth server lands: **personal access tokens** (`terr_pat_` + 256 random
  bits), made, listed and revoked by a person in Terr (`mcp_token.create/list/revoke`, people only, never over MCP),
  shown once, stored as SHA-256 only, at most 90 days and 20 live per person, profile `read` (default) or
  `write-propose`. For scripts and local clients (e.g. VS Code); hosted connectors wait for OAuth (D30).
- **Effective rights:** the person's rights ∩ the profile (`read` = `*:read:all`; `write-propose` adds create and
  update) ∩ the tenant's AI policy (D31). The profile is set as the actor's `limit`, so human-only commands are
  refused too. **Every write from an MCP client or API token is a proposal** (the write policy no longer allows
  `auto` for them); write tools take a required one-line `summary` for the approver.
- **Tenant switch:** MCP stays off by default; tenant admins switch it on (`tenant.update_settings` `mcp_enabled`,
  `mcp_beta_tools`; before, only the platform operator could). Suspension still turns it off.
- **Tools** (39): reads (get, list, search for accounts, contacts, deals, custom records, activities, tasks; timelines;
  duplicate checks; pipelines; buying committee; stage history; `schema_describe`) and proposals (create and update of
  those, `deal_change_stage`, `activity_create`, `task_complete`), listed once in `packages/domain/src/mcp.ts`.
  `schema_describe` lists readable objects, or one object's fields with hidden fields left out (field rules,
  sensitivity, AI policy).
- **Checks per request:** per-IP limit, Origin (DNS rebinding: a browser may call only from Terr's origin),
  `MCP-Protocol-Version`, token (live, tenant active with MCP on, person still a member), per-token limit 60/min
  burst 10 with 429 + `Retry-After`. Tool errors are results with `isError`; internal errors say nothing more.
- **Not yet:** OAuth clients (next C item; tokens and the protected-resource metadata are ready for it); auditing
  every external read (D31); the tenant's `mcp_calls_per_minute` limit (D27) is not applied yet; no real MCP client
  has been tried (spike 3 needs public HTTPS). The protocol versions follow the 2026-07-28 spec read for D31 and are
  NOT VERIFIED against real clients.

## D34 — 2026-12-10 — Own OAuth 2.1 server for MCP clients, with minimal sign-in and consent pages (C4)
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- Juan (2026-12-10): our own authorization server, not a library; minimal server-rendered pages until the web UI (D)
  replaces them. The rest is Claude's design, accepted by Juan (2026-12-11).
- **Flow:** authorization code + PKCE (S256 only) for public clients (no client secrets); `resource` must be
  `<public URL>/mcp` (RFC 8707); the redirect carries `iss` (RFC 9207); metadata at
  `/.well-known/oauth-authorization-server` (RFC 8414) next to the protected-resource metadata (RFC 9728).
- **Clients:** dynamic registration (RFC 7591) at `/oauth/register`: https redirects, or http on loopback (any port,
  RFC 8252); at most 5 redirects; 10,000 registered clients at most and a per-IP limit (initial defaults, not
  measured). Client ID metadata documents (CIMD) are not built yet (they need outbound fetches with the SSRF guard).
- **Pages** (`/oauth/authorize`, `/oauth/login`): sign-in with password and authenticator code on one form (people who
  have not set up an authenticator are sent to Terr first), then consent: the client's name and redirect host shown
  as unverified, the workspace (only tenants with MCP on), and the profile: **read**, or **read and propose** if the
  client asked for `mcp:write-propose`. No script; frames refused; posts only from Terr's origin; errors about an
  unknown client or redirect are shown, never redirected. Design tokens and the canonical light logo.
- **Grants and tokens:** a consent is a grant (one person, one client, one tenant, one profile), the "connection"
  people see and end (`oauth_grant.list`, `oauth_grant.revoke`, people only). Opaque tokens stored as SHA-256 only
  (D30): access `terr_at_` 1 hour; refresh `terr_rt_` 30 days, one use each (every refresh returns a new pair);
  a reused refresh token or code revokes the grant. `/oauth/revoke` (RFC 7009): a refresh token ends the grant.
- **At `/mcp`:** an access token is the person as an `oauth_client` actor with the client id in audit entries and
  proposals, capped by the profile and the AI policy (D31); rate limit per grant. A read connection calling a
  proposal tool gets 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="mcp:read mcp:write-propose"`.
  Switching MCP off for the tenant stops every token at once.
- **Not yet:** CIMD; pre-registering clients by the operator (the table allows it, no CLI); per-connection object
  limits and expiry (built since: D35); a real client tried end to end (spike 3, needs public HTTPS);
  cleaning up unused registrations. Token lifetimes are initial defaults, not measured.

## D35 — 2026-12-10 — Connection profiles: each MCP connection and token narrower than its person (C5)
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- Finishes D31's `effective = user ∩ AI policy ∩ connection profile ∩ field sensitivity`. Claude's design,
  accepted by Juan (2026-12-11).
- **What a connection carries:** objects (none listed = every object the AI policy allows; else object -> read or
  propose), a record scope (all / team: my teams' records and mine / own: records I own, tasks also assigned to me),
  and an end date. Personal access tokens get them at creation (`mcp_token.create`); OAuth connections on the
  consent page (record scope, and an end after 7, 30 or 90 days, 90 preselected, or only on disconnect).
- **Only ever narrower.** `mcp_token.restrict` and `oauth_grant.restrict` (people, their own) take objects away,
  turn propose into read, shrink the scope or bring the end forward; anything that widens is refused with the
  fields named. Widening means a new token or a new consent.
- **Enforcement:** objects and access become the actor's permission limit and narrow the tenant's AI policy (per
  object the lower of the two; unlisted objects none), so the catalogue, `can` and field access all follow. The
  record scope is in RLS too (`app.ai_scope`, in the AI egress policies), because sharing defaults and manual shares
  would otherwise reach past a permission limit: an `own` connection never sees a record shared with its person.
  `schema.describe` and pipelines stay readable by every connection (configuration, not records).
- **Not yet:** a page to narrow connections (milestone D; commands today); objects chosen on the consent page.

## D36 — 2026-12-10 — Schema proposals by agents: how D21 is built (C6)
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- Builds Juan's D21. The mechanics are Claude's design, accepted by Juan (2026-12-11).
- **New permission action `propose`**, used only as `schema:propose:all` (never granted through `*`). An agent may
  propose a schema change only when all three hold: its person may administer or propose schema (`schema:admin` or
  `schema:propose`), its agent role or connection holds `schema:propose:all`, and the AI policy lets `schema` be
  proposed. Then `object.create/update`, `field.create/update` and `record_type.create/update` always become
  proposals (never run directly), with the usual one-line summary.
- **Who gets it by default:** owners and admins (through `*:admin:all`); `sales_manager` gains `schema:propose:all`
  (proposal for review: managers' assistants can suggest fields); a new agent role `agent_schema_designer`
  (`*:read:all`, `schema:propose:all`) for Omy; and a third MCP profile `admin-propose` (`mcp:admin-propose` in
  OAuth; write-propose plus the six schema tools). Reps cannot propose schema, even with an `admin-propose` token.
- **Approval:** only people with `schema:admin` (all scope) decide schema proposals, whatever their approve
  permissions; approving runs the command as them, with every check, the audit naming agent, client and proposal.
- **Stays with people:** in a proposal, `sharing_default`, `sensitivity`, `mcp_exposed` and `ai_guidance` are
  refused (sharing, field protection, AI exposure, and text later fed to AI). Pipelines, stages, record type
  assignments, roles, deletes and AI settings are not proposable at all.
- **Step-up:** a connection calling a tool beyond its profile gets 403 `insufficient_scope` naming the narrowest
  profile that has it (`mcp:write-propose`, or `mcp:admin-propose` for schema tools).
- **Not yet:** a schema-proposal view in the UI (milestone D; `proposal.list` shows them today); proposals that
  bundle several fields (one record per proposal, rule 6).

## D37 — 2026-12-10 — Client ID Metadata Documents, and every external read audited (C7)
- **Accepted by Juan, 2026-12-11** (milestone C review), as built.
- Claude's design, accepted by Juan (2026-12-11). Rules checked against draft-ietf-oauth-client-id-metadata-document-03
  (2 November 2026) and the MCP authorization spec 2025-11-25 (which cites the draft's -00).
- **CIMD:** an MCP client may use an https URL as its `client_id`; Terr fetches the JSON document there and needs no
  registration (`client_id_metadata_document_supported: true` in the metadata). The MCP spec has clients prefer
  this over dynamic registration.
  - The URL: https, a path other than "/", no credentials, query or fragment, already in normal form (ids compare
    as plain strings, so `:443` or `..` are refused); not Terr's own origin.
  - The document: `client_id` equal to the URL; `client_name` and 1 to 5 `redirect_uris` (https or loopback);
    public clients only (no secrets, auth method `none`); `authorization_code` and `code` if grant or response
    types are listed. Redirects in requests must match the document (loopback ports excepted).
  - Fetching: through the SSRF guard (now in `@terr/core`, shared with webhooks): public addresses only, address
    literals included; no redirects; no cookies; at most 5 KB (the draft's recommendation); 5 s timeout. Only at
    authorization, never at the token endpoint.
  - Stored as a `cimd` client and trusted for its Cache-Control max-age, kept between 5 minutes and 24 hours. A
    failed fetch is never stored; network trouble or a 5xx keeps the stored copy; a document whose `client_id` no
    longer matches ends every connection of that client. At most 10,000 such clients.
  - The consent page names the host that publishes the document next to where the app returns.
  - Timeout, cache bounds and the client cap are initial defaults, not measured. Logos are not shown.
- **External reads audited (D31):** every read by an agent or MCP client appends an audit entry with the person,
  client, agent, the parameter names, and the ids and count of the records returned: never field values or search
  text. At most 500 ids per entry. Cost per read at volume is NOT VERIFIED (one hash-chained insert each).
- **Not yet:** a real client tried end to end (spike 3); private_key_jwt clients; refreshing documents in the
  background; rate limits on first fetches beyond the client cap.

## D38 — 2026-12-11 — terr_owner has BYPASSRLS so SECURITY DEFINER functions work under FORCE RLS
- Decision (Juan, 2026-12-11, option 1 of 2). Found by spike 3, the first install that migrated as `terr_owner`
  instead of a superuser.
- **Problem:** FORCE ROW LEVEL SECURITY applies to table owners. The 15 SECURITY DEFINER functions in `app` (token
  resolution, `oauth_tenants`, `seed_tenant`, search and duplicate helpers, GDPR erase, limits) run as their owner,
  `terr_owner`, and saw no rows: no MCP token or OAuth connection could resolve, and the consent page said "MCP is
  off". Every test suite migrated as `postgres` (a superuser, which ignores RLS), so none could notice; the restore
  drill restores as `terr_owner` but its checks never call these functions.
- **Decision:** `terr_owner` gets `BYPASSRLS` (`docker/postgres/initdb/00-roles.sh`). It runs migrations only and the
  app never connects as it; it owns every table and could switch their RLS off anyway, so this adds no real power.
  `terr_app` and `terr_system` keep no BYPASSRLS, checked at startup as before.
- **Guard:** the startup self-check now refuses to run if any SECURITY DEFINER function in `app` or `public` is owned
  by a role that is neither superuser nor BYPASSRLS. `packages/db/test/owner.int.test.ts` migrates as a
  non-superuser `terr_owner` (as production) and shows both sides: without the attribute the functions see nothing
  and the self-check refuses; with it they work.
- **Rejected:** a separate `terr_definer` role owning only these functions (more moving parts; the owner could still
  switch RLS off on its tables).
- **Existing databases:** run `alter role terr_owner bypassrls;` once as the Postgres superuser (done on the mini PC
  for spike 3, 2026-12-11).
- **Not yet:** the other suites still migrate as superuser; only the new suite tests the production ownership.

## D39 — 2026-12-11 — Direct writes over MCP, allowed per tenant and chosen per connection (C8)
- Decision (Juan, 2026-12-11): MCP clients may write without approval. Claude proposed the shape; Juan picked "a new
  write profile" over auto-approve rules and over keeping approvals. Changes AGENTS.md rule 7 and D33's "every write
  from an MCP client or API token is a proposal".
- **Tenant switch** `mcp_direct_writes` (`tenant.update_settings`, tenant admins, human-only): off by default.
- **Per connection:** on the consent page the person may pick "Read and change records directly" (offered only when
  the client asked for writes and a workspace allows it; the server checks the chosen workspace again); personal
  tokens take `direct_writes: true`. Stored as `direct_writes` on `oauth_grants` / `mcp_tokens`, profile
  `write-propose`; never with `read`. People can switch it off later (`*.restrict`), never back on.
- **Effect:** the token resolvers return `direct_writes AND tenant switch`, so switching the tenant off turns every
  such connection back to proposals at once. A direct connection skips the commands' default "agents propose", but a
  command the tenant lists in `command_policies` is still proposed. Everything else is unchanged: deletes, merges,
  sends, exports, sharing, settings, approvals stay forbidden over MCP; schema stays proposal-only (D21); the
  person's permissions, field rules, the AI policy and RLS apply; each write is audited with the person and client.
- **Not for Omy:** Omy's writes still follow the command policies (proposals), unchanged.
- **Told to the client:** the MCP `initialize` instructions say whether writes take effect at once; write tools say
  the result shows whether it ran or became a proposal. Tools still take the one-line `summary`.
- **Fixed alongside:** the protected-resource metadata now lists `mcp:admin-propose` in `scopes_supported`.
- **Challenge scope:** the `/mcp` 401 now names `mcp:read mcp:write-propose` (was `mcp:read`). Spike 3 showed Claude
  asks for exactly the challenge's scope, and the consent page offers only what was asked, so writes were never on
  offer. The person still chooses; Read stays the default.
  That was not enough: Claude then still got only Read, most likely because it sends no `scope` at all. A request
  without a scope now means `mcp:read mcp:write-propose` (was `mcp:read`); the scopes asked for are logged (names
  only) to confirm what clients send.
- **Not yet:** direct writes for custom-object `record.*` are covered by the same rule but not tested separately;
  no per-object choice of direct vs proposal beyond `command_policies`; no UI (milestone D).
- **Review answers (Juan, 2026-12-11):** per-command control through `command_policies` is enough, no per-object
  choice; connections are not asked to consent again when new tools arrive (the profile and objects limit what new
  tools may do); no pre-registered clients for now (only if a client needs one).

## D40 — 2026-12-12 — Milestone B review: webhook destinations, REST aliases, task reminders in the MVP
- Juan reviewed milestone B on 2026-12-12, point by point. Accepted as built: D13 (webhooks on Terr's own delivery
  table), and Claude's parts of D22 (duplicates), D23 (CSV import), D25 (search), D26 (GDPR), D27 (config bundles,
  templates, operator), D28 (members) and D29 (access checks per query), plus the domain spec's [new] items except
  reminders. Search stays prefix matching without stemming (records mix EN/ES/DE; semantic search covers word
  forms later). The three starter templates are fine as starting points.
- **Webhook destinations (Juan: connect to n8n and Slack in future):** generic HTTPS endpoints already serve n8n
  (its Webhook trigger takes Terr's signed POST; n8n checks the HMAC itself), and n8n can write back through the
  HTTP API or MCP. Slack needs its own destination type: it turns an event into a readable message in Slack's
  format, and the Slack URL is sealed like endpoint secrets. Same outbox, retries and delivery log. Not scheduled:
  after the MVP unless Juan pulls it in.
- **REST aliases in milestone D:** resource-style URLs (for example `/api/accounts/<id>`) as thin aliases over the
  same commands, for outside tools such as n8n. The command route (D24) stays the contract.
- **Task reminders are in the MVP** (was post-MVP): a reminder time on tasks and an in-app notification for the
  assignee. Email reminders need a sending mailbox and Juan's OK (rule 12). Which milestone builds them: to plan
  with D.
- **Also accepted as built (Juan, 2026-12-12):** the build notes "Also from B2-B6" inside D14-D21, and D30's
  post-quantum plan.

## D41 — 2026-12-13 — Milestone D scope and tools
- Juan, 2026-12-13: milestone D is the thin UI **plus admin basics** (workspace settings, members, record sharing);
  CSV import and schema editing screens wait. Plan: [milestones/D.md](milestones/D.md).
- The OAuth consent page **stays server-rendered** (small, works without JavaScript); only its look follows the
  design tokens. Sign-in for the app moves into the web app.
- The web app uses **React Router and TanStack Query** (MIT; licence gate applies).
- **Playwright** browser tests (Apache-2.0) run in CI against the api and Postgres.

## D42 — 2026-12-18 — Workflows, inbound integrations and mapping checks
Juan requested workflow creation, inbound connections and mapping checks on 2026-12-17.
On 2026-12-18 he chose [W](workflows-and-integrations.md) before S. An admin chooses a named workspace
member whose permissions apply on every run. Agents may propose drafts or mappings for a human to review.
Only a person may activate. Start with CSV uploads and HTTPS CSV and REST/JSON feeds.
Keep sync one-way and inbound, leave email off, and test conservative limits on the mini PC.
The admin-propose profile covers two additional draft suggestions. Workspace administrators decide these
in Approvals. Accepted drafts initially name the reviewer and require separate checks and human activation.
Use synthetic records. Live access to customer data or named vendors still requires Juan's approval.

## D43 — 2026-12-19 — Public domain terrcrm.de, served through a Hostinger edge
- Decision (Juan, 2026-12-19): Terr's public origin and OAuth issuer is **`https://terrcrm.de`**; the Pages renderer
  (D6, D8) is **`https://pages.terrcrm.de`**. This answers open question 9. The domain is registered at febas; its
  nameservers point to Hostinger, which holds the zone.
- Path: browser / MCP client → Hostinger Business web hosting (Node app running `gateway.mjs` in `edge` mode, only for
  `terrcrm.de`) → Tailscale Funnel → mini PC (`gateway.mjs` in `origin` mode, shared key header) → api. Pages is a PHP site
  on the same plan serving the `index.php` from `scripts/package-pages.mjs`, built from the same image as the api.
- The previous trial origin `crm.mypadelpath.com` answers with a 301 to `https://terrcrm.de` (front page only; deeper
  paths return 404). Changing the issuer ended existing sessions and MCP grants: connectors reconnect to
  `https://terrcrm.de/mcp`.
- **Deviation from D30:** TLS for visitors ends at Hostinger's edge, not on our own box, so Hostinger sees the traffic
  in clear before the tunnel. Whether that edge offers X25519MLKEM768 is NOT VERIFIED. Chosen for the trial because the
  home line is behind carrier-grade NAT; a pass-through relay (TLS ending on the mini PC) or EC2 (A.5) restores D30.
- Cost: Hostinger plan already paid until 2027-01-24; no extra spend. Fictional test tenant only until Juan approves
  real customer data (AGENTS.md rule 12).

## D44 — 2026-12-20 — Personal organization in Pages

Implementation choice for review. A folder is a member's navigation preference. Moving an item
never changes its owner, visibility or placement. The reader and studio share a versioned library per
workspace member (migration 0038). Keeping folders separate from guest storage prevents a page script
from reading a member's other page references or folder names.

The human-only commands `page.library` and `page.organize` require Pages read access. Writes follow
the existing personal preferences policy. RLS isolates members and workspaces. Commands check current
page visibility and discard inaccessible references from responses, including personal exports. Audit
entries and events carry the operation or counts without names or contents. Erasure advances the version
to prevent a stale edit from repopulating a cleared library. No additional MCP tools.

## D45 — 2026-12-20 — Human-controlled call transcripts and local Omy review

Implementation choice for review. A person can attach Omy to a call or meeting and choose a review
template. Browser rules select verbatim excerpts and link them to the transcript. A person reviews
each task before normal task creation. This path grants no tools to an external principal, uses no
language model and has no conferencing provider. Live captions require participant agreement and
local speech recognition. A dedicated window can request one source, a microphone or a selected tab.

The timeline can be visible through any linked record. That reach is too broad for verbatim speech.
Migration 0039 stores transcripts separately under forced RLS, direct activity access and body field
rules. Versioned writes prevent lost edits. A transcript revision keeps citations from pointing to
different words after a correction. Call audit and event metadata omit speech. See [calls.md](calls.md)
for the access rules, review workflow and limits.

## D46 — 2026-12-22 — Opt-in meeting participant

Juan asked for a visible guest that can join a Google Meet, Zoom or Microsoft Teams link. The
implementation uses the Recall.ai EU bot API and native meeting captions. Provider selection is
for review. Enabling a live workspace requires approval of the provider, agreement, data use and
spend. GitHub changes and test runs use fictional data and no vendor account.

**Invite Omy** is an explicit, immediate action with participant agreement. **Add Omy** still works
locally (D45). One human command reserves an invitation and consumes one daily allowance before
a single provider request. A workspace allowlist, finite usage limits, a public HTTPS callback and
signed events are required for normal operation. Losing the join response triggers no automatic
retry. The guest has no CRM tools. Only a private command may deliver the final text, subject to
current record rights and a transcript revision check. See [calls.md](calls.md) for provider data,
retention, limits and recovery.

## D47 — 2026-12-25 — PowerPoint and Word files from CRM records

Juan asked for presentation creation in Terr, modelled on an earlier project of his. Implementation choices for review:
- Structured slides plus a free layout. Juan asked for the layouts and other features after the first version: cards, images,
  logo, free positioning, conditions, totals, undo, shared templates and Word.
- Creating a file is an export. It needs export and read permission per object, and is audited without values.
- Templates are private per member, like saved views (migration 0041). Schema administrators can also keep workspace
  templates, like record layouts (migration 0042). Human-only, with no MCP tools.
- AI text uses the workspace's own model (D48).
- Images live inside the template, re-encoded in the browser. There is no file storage or link to fetch.
- Our own small file writers. `pptxgenjs` fails the licence gate through `pako` (`MIT AND Zlib`). Allowing Zlib is
  Juan's decision, and the gate is unchanged.

D45, D46 and migrations 0039 and 0040 belong to the call assistant. See [presentations.md](presentations.md).

## D48 — 2026-12-25 — Bring your own AI model

Juan chose "BYOM" for AI text in presentations. Each workspace connects its own OpenAI-compatible endpoint and key, so
the customer picks and pays the provider. Terr calls no vendor on its own account. Implementation choices for review:
- One connection per workspace, off by default, `ai_policy` administrators only (migration 0043). Use follows the AI egress
  policy (D31) and export rights. Record values are sent only when the person asks for it, per draft.
- This extends rule 9 with a `custom` backend. The rule's text in AGENTS.md is unchanged and needs Juan's edit. Bedrock and
  Mistral on Terr's own account still need his go.
- The monthly limit is a reservation in Postgres. The in-memory `BudgetGuard` cannot hold across calls and restarts.
- The API makes the call between two short transactions. No prompt or answer is stored.
- Private origins only from the operator's list, because any workspace admin can enter an address.
- Omy does not use this connection yet.

See [own-ai-model.md](own-ai-model.md).

## D49 — 2026-12-26 — Apps, a review queue and a fuller script environment

Juan asked for Pages without the narrow JavaScript limits, apps that business users can add as HTML, an administration screen
like Microsoft's "Manage apps", and "can't leak data, so no script injection". This amends D8 ("not a framework"). Choices for review:
- **Isolation stays.** Page code still runs in QuickJS and never in the browser's own engine. Native code in a sandboxed frame
  has ways out that a CSP does not close, such as WebRTC. The interpreter now holds a full DOM and sends changes to the renderer.
- **One allow-list** (`packages/domain/src/pages/allowed.ts`) for uploads and for every change a script makes. HTML built at run
  time is parsed in an inert document and rebuilt from the list. `eval` and `Function` are removed.
- **Modules and components:** Preact (MIT) and htm (Apache-2.0) are built in, and `react` imports resolve to Preact. No npm at run time.
- **New kind `app`** and migration 0044. Owners submit, withdraw and resubmit. Only `page:approve` publishes or sends back.
  A new draft leaves the queue. An "everyone" audience needs `page:approve` and `page:share`, checked in SQL too.
- Agents and MCP clients still only draft. Submitting is a person's step.

See [pages.md](pages.md#apps).

## D50 — 2026-12-26 — Outside data for apps goes through Terr's server

Juan asked whether apps could call listed domains. A domain allow-list in the browser would let an app send any record to that
domain, against "can't leak data". Instead (migration 0045), choices for review:
- `page:admin` describes a connection: address, sealed key, and named `GET` requests with typed values. Apps name a request in
  their manifest, and the reviewer sees the host and the values it sends. The version approval covers it.
- The API fills in and encodes the values, checks the host, blocks private addresses, follows no redirect, and caps size and time.
- The remaining way out is the declared values, sent to a host an administrator chose. Free text is allowed but flagged.
- Reading only. Writing to other systems stays with workflows and webhooks.
- One shared key per connection, not the viewer's own sign-in to that system. Per-person sign-in would be a later step.
- People only: no MCP tool, and agents can't call it. Calls are audited with the request's name, without values or answers.

See [pages.md](pages.md#apps).

## D51 — 2026-12-29 — Keep the host's data on deploy; alarms on silence

Juan asked to protect the host's disk and fix the alarms, in code only. Postgres lives on the host's root volume.

**Disk.** The AMI is pinned (`terr:hostAmiId`, gitignored context) instead of "newest at deploy", because a new AMI replaces the
instance. As a second line, the instance and its volume are kept if the stack replaces or drops them, and termination
protection is on for the instance and the stack. OS updates now need a deliberate step. A replaced host still starts empty: restore the
backup, then delete the old instance by hand (it keeps costing money until then).

**Alarms.** The nightly job publishes `BackupSucceeded` and `AuditVerified` only when each succeeds, and no data for over 26 hours
is an alarm. This also covers a host that is off or a timer that never ran. The email arrives a few hours after the 26, not at once.
Disk use is now sent before the dump. `alertEmail` is required, so alarms can't be created without a recipient.

**Rollout order** (needs Juan's go):
1. Take a backup and an EBS snapshot. Set `terr:hostAmiId` to the AMI of the **running** instance (EC2 console), not the newest.
2. Build and pin the new images (the api image carries `audit-verify`), upload the bundle, restart, and start `terr-backup.service`
   once. Check that both metrics arrive in CloudWatch.
3. Deploy `TerrHost` only if the change set shows **no replacement** of the instance. Otherwise stop.
4. Deploy `TerrGuard`. Before step 2 its two new alarms would fire at once. Check that the alert email's subscription is confirmed.

## Open questions (J0: Juan's actions, no code)
| # | Question | Blocks | Answer |
|---|---|---|---|
| 1 | Host + GPU volume scenario: E3 / E4 / L1 / L2 / raise budget to ≈ $40 (HANDOVER-aws §9.2) | A.5 | |
| 2 | Actual used space on the 130 GB GPU volume; snapshot it now? | A.5 | |
| 3 | Budget re-scope: tags `project=crm`/`project=qwen`, scope `qwen-gross-guard`, new `terr-guard` alerts-only, rename `max-10-usd`; thresholds | A.5 | |
| 4 | Does the GPU stop Lambda filter on `<GPU_INSTANCE_ID>` only? | A.5 | |
| 5 | Bedrock verification support case opened? First model Nova Lite or Micro? | A0 (spike 4), E | |
| 6 | Billing → Credits → *Applicable products* (Lightsail, Nova, Qwen3 32B); expiry of the 4 × $20 credits | A.5 | |
| 7 | Mistral EU interim: yes/no, which Omy agents, who signs the DPA | E | |
| 8 | Private Qwen batch worker (§6 items 2-5) | H | |
| 9 | ~~Domain / OAuth issuer: `crm.padel24seven.de` or a new domain~~ | A.5 | 2026-12-19 Juan: `terrcrm.de`, Pages on `pages.terrcrm.de` (D43). |
| 10 | Monthly token budget (suggested ≤ $3-5) and GPU-hour cap (≤ 2 h/day, ≤ 10 h/month) | E | |
| 11 | Staging: second Compose project on the host, or none until MCP connector tests | A.5 | |
| 12 | UI/draft language(s), team size, embedding model + dimension | B | 2026-12-05 Juan: EN + ES + DE; more than 20 users; local multilingual model via Ollama, model and dimension picked in spike 7 (D10). |
| 13 | ~~Provide the CRM domain spec `HANDOVER.md` (§6-§10) and `PROMPT.md`~~ | B | 2026-12-05 Juan: not available; write it from the plan → `docs/domain-model.md` (D10). Business-specific points still open there (§13). |
| 14 | ~~GitHub repo~~ → `jhernandezolmos/TerrCRM` (D1), public | A | 2026-12-05 Juan: redact AWS account/resource IDs before pushing. Placeholders in git; real values only in `infra/cdk.context.json` (gitignored). |
| 15 | Name clash with the coding app (also "Terr"): keep both, or rename one? | — | |
| 16 | AWS Amplify Hosting for the web UI only (`apps/web`), API staying on the mini PC; needs same-domain subdomains for sign-in cookies | after D | 2026-12-08 Juan: noted as an option. Amplify's own backend (managed sign-in, API generated from tables, Lambda-only background work) does not fit Terr (D12, AGENTS.md rule 3). No AWS before A.5 + Juan's go. |

### 2026-12-16 — Administration navigation (Juan)

Keep object configuration and connections in a dedicated administration area. Preserve access to business records and personal revocation controls. Existing command permissions remain authoritative.
