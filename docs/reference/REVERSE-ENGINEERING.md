# Reverse engineering of leading working CRM systems (agentic/MCP surface) — 2026-12-05

Author: Grok Bot for Juan Hernández. Method: `reverse-engineer-anything` skill. **Full source repo (Twenty) → normal repo tools (rg/sed) with file:line citations. Shipped npm packages → REA `analyze_javascript_application` (static, inert parse, never executed) plus grep of the shipped `dist`/`lib`.** Hosted, closed services (HubSpot remote MCP, Salesforce Hosted MCP, Attio MCP, Zoho MCP) → **public vendor docs only**.

Rules kept: public packages and docs only; no private APIs, no credentials, no network calls to vendor APIs, nothing executed. **We adopt patterns, never code** (licences below are noted for provenance only; no code is copied into the product). Every claim is labelled **[O] observed**, **[I] inference** or **[U] unknown**, with an Evidence reference: `ev_…` = REA Evidence ID; `path:line` = file in the artifact/source; `URL` = public doc read on 2026-12-05.

Static analysis limits (REA, all runs): coverage is *partial*; static imports/relations do not prove runtime behaviour; absence of a finding is not proof of absence.

---------------------------------------------------------------------

## 0. Artifacts (provenance)

| ID | Artifact | Version / licence | sha256 (tarball) | Local path |
|---|---|---|---|---|
| A1 | `@hubspot/mcp-server` (official, local stdio, beta) | 0.4.0 / MIT (README: Early Adopter terms) | `8624301f45ec11f7a3d57aedb6d279b7cd499bced03cf4a4eb7255039bbdb46a` | `/workspace/crm-agentico-research/artifacts/hubspot-mcp-server-0.4.0/` |
| A2 | `@salesforce/mcp` (official, `sf-mcp-server` CLI) | 0.30.15 / Apache-2.0 | `7cd9f0a3437b5102d01d8d629fd1666487414c1256487fe60245a86b66e831b6` | `…/salesforce-mcp-0.30.15/` |
| A3 | `@salesforce/mcp-provider-dx-core` (official tool provider) | 0.10.0 / Apache-2.0 | `21fd42e121cee0e49bfbd1525d1ffb83fd07233f0f6443f50528fb554873cbc4` | `…/salesforce-mcp-provider-dx-core-0.10.0/` |
| A4 | `attio-mcp` (**community**, by kesslerio — not Attio's official server) | 2.0.1 / Apache-2.0 | `877780667b13d46d6d91422abb4c5b2b6be3bd84e8cb312b29a48404f1159043` | `…/attio-mcp-2.0.1/` |
| S1 | Twenty (full source, AGPL-3.0 + files marked `/* @license Enterprise */` under a commercial licence) | commit `e7096a88e6c2` (2026-12-05 12:53 CET) | n/a | `/workspace/crm-agentico-research/twenty-src` |

No official npm MCP package was found for Attio, Zoho or Pipedrive (npm search); their official servers are hosted, so docs are used (D3, D4).

REA Evidence:
- A1 HubSpot package dir (sha256 dir `90adcdc5…`): summary `ev_29ab07ee3667ddcca70450d35dafe2cca0d3fd6139a0f2522121f106c73cfe5f`, parent `ev_32b44defc52ac9b370b21803301075e0b55ce35005642969724c8224c48e6e84` (36 files, 35 JS parsed, 315 findings, partial coverage).
- A2 Salesforce MCP (selected: package.json, lib/index.js, lib/sf-mcp-server.js, lib/utils/rate-limiter.js, lib/utils/auth.js; dir sha256 `d0a268db…`): summary `ev_0baa97e6780d52b4c0befdcf7507b4564cd311e807685011b4abac1b54dff252`, parent `ev_cf7e02df996582c699a5e80548b330fa84e6acf5e9950f80a5fd8e9b1443c526` (4 JS parsed, 46 findings).
- A3 dx-core (dir sha256 `6a276a1c…`): summary `ev_448342fb74be9a2899948592ffb392c7f7c8f1c98246e22d3bbd96dbe08fba7c`, parent `ev_cd7dacbd410a760020baf2e8186511284126ee9970c03ff62dc80d50646d78b6` (34 JS parsed, 477 findings).
- A4 attio-mcp: a whole-package run **timed out** (1,891 files); a bounded run on 6 selected files succeeded: summary `ev_a1654888099b1258d996035238fde3cb21ade55eaac5544b21d06c5ee18d4706`, parent `ev_3e1a678f60a61b7adc4d6943d0fcf3955661910c55a5fa6ee37c272b9cc300fe` (dir sha256 `e44cb072…`; 1,879 files outside scope → relations through them unknown).

Docs:
- D1 HubSpot remote MCP: https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server · …/create-a-custom-mcp-connector · …/remote-mcp-server-tools · https://developers.hubspot.com/changelog/remote-hubspot-mcp-server-is-now-generally-available (GA 2026-04-13)
- D2 Salesforce Hosted MCP: https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/sobject-reads.html · …/create-external-client-app.html · …/security-best-practices.html · …/hosted-mcp-servers-overview.html
- D3 Attio MCP (official, hosted): https://docs.attio.com/mcp/overview
- D4 Zoho CRM MCP: https://www.zoho.com/crm/developer/docs/mcp/overview.html
- D5 MCP spec 2026-07-28: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization and …/client-registration; changelog in the spec repo.

---------------------------------------------------------------------

## 1. HubSpot

### 1.1 Local package A1 (`@hubspot/mcp-server` 0.4.0)
- [O] Local **stdio** server; auth = a **private-app access token** from env (`PRIVATE_APP_ACCESS_TOKEN` or `HUBSPOT_ACCESS_TOKEN`); README advises "Consider starting with read-only scopes"; API base overridable (defaults to `https://api.hubspot.com`). (A1 README, dist; `ev_29ab07ee…`)
- [O] **21 tools**: `hubspot-get-user-details` (described as "call first"; returns token scopes, owner, account), `list-objects` (limit ≤ 500), `search-objects` (≤ 100, filterGroups OR-logic), `batch-read/create/update-objects` (≤ 100 each), `get-schemas`, `list/get/create/update-property`, `list-associations`, `get-association-definitions`, `batch-create-associations`, `create/get/update-engagement`, `list/get-workflows` (read-only), `get-link` (builds UI deep links), `generate-feedback-link`; one prompt (sales coach). (A1 dist tool files)
- [O] **No delete/archive tool** in the catalogue. (A1 dist)
- [O] Every tool declares MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`); writes have `readOnlyHint:false, destructiveHint:false`. (A1 dist)
- [O] Write tools carry a description warning: modify data only when the user explicitly asked. [I] That is **approval by prompt text only — not enforced server-side**. (A1 dist)

### 1.2 Remote server (docs D1)
- [O] `https://mcp.hubspot.com`, **OAuth 2.1 + PKCE required**; requests **act as the signed-in user** and respect that user's HubSpot permissions; **not designed for unattended use** (use REST + service key for that). (D1)
- [O] Scopes are **not hand-configured**: derived from the server's tools at install time + what the user grants; new tools → users must re-install to grant new scopes. (D1 custom connector)
- [O] `discover_hubspot_schema` returns object types and the **user's read/write access per type**; `manage_crm_objects` **checks write access first, shows a proposed-changes summary and requires explicit user confirmation** before create/update. (D1 tools)
- [O] With "Sensitive Data" on, activity/conversation data is **blocked from MCP** even though the REST API still allows it. (D1)
- [O] GA 2026-04-13 added writes; some objects stay read-only. (D1 changelog)

## 2. Salesforce

### 2.1 Local packages A2/A3 (`@salesforce/mcp` 0.30.15 + dx-core 0.10.0)
- [O] oclif CLI `sf-mcp-server`. **`--orgs` is a required allow-list** (DEFAULT_TARGET_ORG, DEFAULT_TARGET_DEV_HUB, a username/alias, or `ALLOW_ALL_ORGS` flagged "use with caution"); **`--toolsets`** (orgs, metadata, data, users, …; `all` not recommended), **`--tools`** (individual), **`--allow-non-ga-tools`**, **`--dynamic-tools`** (experimental: minimal core + `list_tools`/`enable_tools` to load more at runtime), `--no-telemetry`. (A2 README, lib/index.js `ev_0baa97e6…`)
- [O] Each tool declares a **release state (GA / NON_GA)** and its toolsets; NON_GA tools are hidden unless opted in. (A3 tool classes, `ev_448342fb…`)
- [O] **Rate limiter = token bucket**, defaults **60 calls/min, burst 10**, applied in a wrapper around **every tool callback**; on limit it returns an MCP error result with "retry after N s" and emits a `TOOL_RATE_LIMITED` telemetry event. (A2 lib/utils/rate-limiter.js:121-128; lib/sf-mcp-server.js:43-80)
- [I] The limiter is only constructed when a `rateLimit` option is passed (sf-mcp-server.js:43); whether the CLI passes it by default is **[U]** (not found in lib/index.js by grep).
- [O] Telemetry is **on by default**, disabled by `--no-telemetry` (lib/index.js:92-132); tool-call telemetry records name, runtime and response size (not content, per the code path read) (sf-mcp-server.js).
- [O] Auth uses orgs already authorised in the local `sf` CLI (no token handling in the MCP server itself) (A2 lib/utils/auth.js).
- [O] dx-core tools include `run_soql_query` (`readOnlyHint:true`), `deploy_metadata`/`retrieve_metadata` (`destructiveHint:true`), `delete_org` (empty annotations; description "ALWAYS confirm with the user before deleting an org"), `assign_permission_set`, `create_scratch_org`, `run_apex_test`, `run_agent_test`, `resume_tool_operation`, `list_all_orgs` (GA, read-only), `open_org`/`create_org_snapshot` (NON_GA). (A3 lib/tools/*.js:56-110)
- [I] Like HubSpot's local server, destructive confirmation is **prompt-level**, not enforced.

### 2.2 Hosted MCP servers (docs D2)
- [O] Servers are **split by capability**: `platform/sobject-reads` (read-only: schema, SOQL, SOSL `find`, user info, relationships), **SObject Mutations** (create/update), **SObject Deletes**, **SObject All**; plus custom tools from Apex/Flows/Named Queries. Read-only is recommended as the starting point and "satisfies human-in-the-loop requirements". (D2 sobject-reads, overview)
- [O] `getObjectSchema` has an **index mode** (compact list of objects) and a **detail mode** (fields, picklists, relationships **plus admin-authored guidance**) — "optimized for LLM consumption". (D2)
- [O] OAuth: **authorization-code flow only + PKCE mandatory**, External Client App with scopes `mcp_api` + `refresh_token`, JWT access tokens for named users; **servers disabled by default** (explicit admin enablement); agent has the user's CRUD, FLS and sharing; actions attributed to the named user in audit trails. (D2 security, ECA)

## 3. Attio

### 3.1 Community package A4 (`attio-mcp` 2.0.1, not official)
- [O] ~33 tools in "full" mode (e.g. `records_search`, `records_get_details`, `records_create`, `records_update`, **`records_delete`**, `records_batch`, `list_entries_*`, `lists_*`, `notes_*`, `workspace_members_*`) (A4 dist/handlers/tool-configs, dist/constants/tool-names.js).
- [O] **`ATTIO_MCP_TOOL_MODE=search`** restricts the server to a 3-tool allow-list (search/fetch/health) for clients without full MCP; the check **fails closed** on aliases. (A4 dist/config/tool-mode.js:1-45; `ev_a1654888…`)
- [O] **Annotations are derived from one "operation facts" record per tool** (`readOnly`, `destructive`, `idempotent`), not hand-written per tool. (A4 dist/handlers/tools/operation-descriptor.js:3-40)
- [O] Retries with exponential backoff, max 3, initial 1 s, on 408/429/5xx. (A4 dist/api/operations/retry.js:11-29)
- [O] Auth: API key or OAuth access token from env/config (`ATTIO_API_KEY`, `ATTIO_ACCESS_TOKEN`) (A4 dist/smithery.js:64-70).

### 3.2 Official hosted server (docs D3)
- [O] `https://mcp.attio.com/mcp`, **OAuth as the Attio user, no API keys**; tools: list-objects, search/list/get records, create/upsert/update/**merge** records, attributes, lists, notes, tasks, meetings, calls, emails. **"Read operations are auto-approved while write operations request confirmation."** (D3)
- [U] Whether confirmation is enforced server-side or by client annotations is not stated.

## 4. Zoho CRM (docs D4)
- [O] Four hosted servers **split by capability**: **Data Insights** (read-only COQL, modules, field schemas), **Data Operations** (CRUD + bulk), **Module Customization** (custom modules/fields/layouts), **Workflow & Process Automation**. OAuth on first use; **all actions scoped to the user's CRM role**; switching org = disconnect and re-authenticate. (D4)

## 5. Twenty (full source S1, normal repo tools)

Paths are relative to `packages/twenty-server/src/` unless stated.
- [O] **Metadata-driven model**: object/field metadata entities; object flags `isCustom`, `isRemote`, `isSystem`, **`isAuditLogged`**, `isSearchable`, `labelIdentifierFieldMetadataId` (engine/metadata-modules/object-metadata/object-metadata.entity.ts:127-217). **25 field types** incl. ACTOR, ADDRESS, CURRENCY, EMAILS, PHONES, LINKS, FULL_NAME, RELATION, MORPH_RELATION, SELECT/MULTI_SELECT, RICH_TEXT, RAW_JSON, TS_VECTOR (packages/twenty-shared/src/types/FieldMetadataType.ts). Also formula fields and validation rules modules (engine/metadata-modules/formula-field, validation-rule).
- [O] **Tenancy = one Postgres schema per workspace** (`workspace_<base36(id)>`) (engine/workspace-datasource/utils/get-workspace-schema-name.util.ts:4). **No Postgres RLS policies** found (`rg "ENABLE ROW LEVEL SECURITY|CREATE POLICY"` → none).
- [O] **Permissions**: roles with flags (`canUpdateAllSettings`, `canAccessAllTools`, `canReadAllObjectRecords`, `canDestroyAllObjectRecords`) and **assignability to users, agents, API keys and applications** (engine/metadata-modules/role/role.entity.ts:37-94); object permissions with **soft-delete distinct from destroy** (object-permission.entity.ts:53-68); field permissions `canReadFieldValue`/`canUpdateFieldValue` (field-permission.entity.ts:120-131).
- [O] **Row-level permissions, record sharing, access groups, private records and validation rules are `/* @license Enterprise */`** (commercial, not AGPL): e.g. engine/metadata-modules/row-level-permission-predicate/entities/*.ts:1, engine/permissions/internal/{rls,record-share,access-group,private-record}; 847 files carry the marker. Row-level predicates are applied in the ORM layer (engine/twenty-orm/repository/workspace-repository.ts, `rowLevelPermissionsApplied`).
- [O] **Agent approvals**: a `propose_tool_call` pausing tool takes `toolName`, `arguments` and a one-sentence **`summary` shown to the decider**; the decider can **approve (optionally an allowed alternative tool, optionally editing arguments) or reject with feedback**; for record updates **only proposed fields may be edited, because only those fields were snapshotted to detect a conflict**; outcomes `executed | rejected | failed | conflict`, and a conflict returns the record's latest values. Approval cards are **single-record**: multi-record calls are narrowed to one record. (engine/metadata-modules/ai/ai-agent-execution/pausing-tools/propose-tool-call.pausing-tool.ts:10-110, :307; types/proposed-tool-call-answer.type.ts:3-7; utils/narrow-database-crud-call-to-one-record.util.ts)
- [O] **MCP endpoint**: guarded by `McpAuthGuard` + an access-policy guard accepting **user sessions, API keys, OAuth clients and applications (with user / without user / with agent)** + "workspace not suspended" (engine/api/mcp/controllers/mcp-core.controller.ts:38-56). On 401 it returns **`WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp", scope="…"`** (engine/api/mcp/guards/mcp-auth.guard.ts:14-36). Protocol revision **2026-07-28** (constants/mcp-modern-protocol-version.constant.ts). Three **tool modes `generic | direct | meta`** (types/mcp-tool-mode.type.ts) with discovery tools `get_tool_catalog`, `get_workspace_schema`, `list_object_metadata_names`, `list_skills` (engine/api/mcp/tools/). **Excluded from MCP**: `code_interpreter`, `http_request`, `read_file` and navigation tools (constants/mcp-excluded-tool-names.constant.ts).
- [O] **Annotation policy**: only overwrite/delete tools are marked destructive ("flagging every write would prompt on each call"); `openWorldHint` true for writes (engine/api/mcp/utils/get-mcp-tool-annotations.util.ts).
- [O] **Outbound webhooks**: HMAC-SHA256 with headers `X-Twenty-Webhook-Timestamp`, `X-Twenty-Webhook-Signature` (over `timestamp:body`) and `X-Twenty-Webhook-Nonce` (engine/metadata-modules/webhook/jobs/call-webhook.job.ts:44-98; documented in engine/core-modules/open-api/utils/computeWebhooks.util.ts:25-31). Inbound provider webhooks verify Svix signatures with a 5-minute timestamp tolerance (modules/messaging-webhooks/drivers/resend/services/resend-webhook-verifier.service.ts:11-44).
- [O] **Audit/event logs**: an event-logs module with ingest, retention and cleanup, object events, usage events, application logs (engine/core-modules/event-logs/*); ClickHouse referenced in cleanup/registry. [I] Twenty's audit is an analytics-style event log, **not a tamper-evident hash chain**.

---------------------------------------------------------------------

## 6. Cross-system patterns → what we adopt (design deltas)

| # | Pattern (evidence) | Our design before | Decision |
|---|---|---|---|
| P1 | **Capability-split surfaces**: SF sobject-reads/mutations/deletes (D2), Zoho 4 servers (D4), Attio `search` mode (A4), HubSpot no delete tool (A1) | One `/mcp` with per-token scopes | **Confirmed + sharpened**: MCP tool *profiles* per token/client: `read` (default), `write-propose`, `admin-propose`. **No delete/merge tools over MCP in the MVP**; deletes stay UI-only. |
| P2 | **Act as the user, inherit permissions** (HubSpot, SF FLS/sharing, Zoho, Attio) | OAuth user tokens + RBAC + RLS | **Confirmed**: every MCP call runs as `user ∩ client-scope ∩ tool-profile`; agents get their own **roles assignable to agents** (Twenty role.entity.ts:85). |
| P3 | **Schema discovery first, with access flags and admin guidance** (HubSpot `discover_hubspot_schema`, SF `getObjectSchema` index/detail + admin guidance, Twenty `get_workspace_schema`) | `describe_schema` tool | **Changed**: `describe_schema` gets **index mode + detail mode**, returns the caller's **read/write per object and field**, and an **admin-authored `ai_guidance` text per object/field** (new column in `field_definitions`/`object_definitions`). |
| P4 | **Write confirmation**: prompt-level only in local packages (A1, A3) vs server-side summary+confirm (HubSpot remote D1, Attio D3), Twenty `propose_tool_call` with snapshot conflict detection (S1) | `AgentProposal`, human-only approval in UI, no approve tool in MCP | **Confirmed (server-side, never prompt-only)** + **added**: proposal stores a **before-snapshot of the touched fields**; approval may edit **only proposed fields**; on approve, if current ≠ snapshot → outcome `conflict` with latest values (no blind overwrite); outcomes `executed | rejected | failed | conflict | expired`; mandatory one-line `summary`; **one record per proposal** (bulk = N proposals or a batch card listing each record). |
| P5 | **Annotations from one source of truth** (Attio operation facts; Twenty policy: only overwrite/delete = destructive) | Hints per tool | **Changed**: generate `readOnlyHint/destructiveHint/idempotentHint/openWorldHint` from the command registry; `destructiveHint` only for overwrite/delete-class commands. |
| P6 | **Allow-lists and release gating** (SF `--orgs`, `--toolsets`, GA/NON_GA, `--dynamic-tools`; Twenty tool modes `meta`) | `mcp_exposed` per field/object, per-tenant opt-in | **Confirmed + added**: per tool `release_state` (`ga`/`beta`; beta hidden unless the tenant opts in); optional **lazy catalogue** (`list_tools`/`enable_tools`) later if the tool list grows (post-MVP). |
| P7 | **Rate limiting per tool call** (SF token bucket 60/min, burst 10, error with retry-after) + client retries on 429 (A4) | Rate limits per token | **Confirmed**: token bucket per PAT/OAuth client (default 60/min, burst 10, configurable), MCP error result with retry seconds, `429` + `Retry-After` on HTTP. |
| P8 | **OAuth shape**: auth-code + PKCE only, servers off by default (D2); scopes derived from tools (D1); `WWW-Authenticate` with `resource_metadata` (S1); spec 2026-07-28: CIMD preferred, DCR deprecated, `iss` (RFC 9207) (D5) | OAuth 2.1, CIMD+DCR+pre-registered, PKCE, RFC 8707/9728/8414/9207 | **Confirmed**. **Added**: MCP **disabled per tenant by default**; consent screen lists the tool profile; changing tools → re-consent. HubSpot "not for unattended use" → **PATs are for scripts only, never for the Claude/Copilot connectors**. |
| P9 | **Open-world tools excluded from MCP** (Twenty excludes code interpreter, HTTP, file read) | not explicit | **Added**: no tool that fetches URLs, runs code or reads server files is exposed over MCP. |
| P10 | **Sensitive-data carve-out** (HubSpot blocks activities from MCP when Sensitive Data is on) | `mcp_exposed` flags | **Confirmed**: field/object sensitivity class; `restricted` is **never** MCP-exposed regardless of role. |
| P11 | **Webhooks** HMAC with timestamp + nonce, receiver tolerance window (Twenty) | HMAC webhooks | **Confirmed + detail**: sign `timestamp + "." + body`, send `id`/nonce, document a 5-minute tolerance and replay cache. |
| P12 | **Row-level security is paid in Twenty** (Enterprise licence) and is ORM-level, not Postgres RLS | Forced Postgres RLS in our own core | **Confirms the build-own decision**: our tenant/owner isolation is in Postgres (forced RLS), independent of app bugs, with no licence dependency. |
| P13 | **Audit**: Twenty event log is analytics-style (no hash chain); SF attributes actions to the named user (D2) | hash-chained audit | **Confirmed**: keep the hash chain; record **actor = user + client_id + agent_id + proposal_id** for every MCP-originated change. |
| P14 | **Telemetry on by default** (SF) | none to vendors | **Decision**: no third-party telemetry; local metrics only. |

## 7. Unknowns (not resolved by this RE)
- [U] Runtime behaviour of any package (nothing executed; static only).
- [U] Whether HubSpot/Attio confirmation is server-enforced for every client or relies on client support for elicitation/annotations.
- [U] Salesforce: whether the CLI enables the rate limiter by default; hosted servers' rate limits (not in the pages read).
- [U] HubSpot remote / Attio / Zoho rate limits for MCP specifically (not in the pages read).
- [U] Twenty: exact semantics of `meta` vs `generic` MCP tool modes beyond the names and discovery tools; Enterprise RLS performance.
- [U] Agentforce "trust layer" internals (not covered by the public pages read).
