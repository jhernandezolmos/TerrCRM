# Security model: who can see and change what

Status: **design, decided in D5 (2026-12-05)**. Roles, permission sets, field rules and the last-owner rule are built
(milestone A); sharing defaults, shares and record types come in B (see "Build plan" at the end).
Scope: access inside one tenant (the platform operator and sandboxes: [tenancy-and-sandboxes.md](tenancy-and-sandboxes.md), D11). Isolation *between* tenants is forced RLS on `tenant_id` (see
[architecture.md](architecture.md) and skill `postgres-rls`) and is not repeated here.
The objects it applies to are specified in [domain-model.md](domain-model.md) (D10).
Who the user *is* (sign-in: password + mandatory authenticator, sessions, invites) is D12 in
[decisions.md](decisions.md); this file starts once a signed-in user has picked a tenant.

## 1. The model in one paragraph

A user gets **one role** (like a Salesforce profile) plus any number of additive **permission sets**. Together they
grant **object permissions** (`action × object × scope`) and **field rules** (hidden / read / edit). Which *rows* a user
can reach is the union of four sources: the object's **sharing default**, the **scope** of their permissions
(own / team / all), **manual shares** on individual records, and nothing else. **Record types** decide which picklist
values, required fields and pipeline a record uses. AI clients and Omy agents never get more than the user they act for,
minus whatever their tool profile and field sensitivity remove.

## 2. Concepts

| Terr concept | Salesforce equivalent | Where it lives |
|---|---|---|
| Role | Profile | `permission_sets` row with `kind = 'role'`; `memberships.role_id` |
| Permission set | Permission set | `permission_sets` row with `kind = 'set'`; `user_permission_sets` |
| Object permission | Object CRUD + "View/Modify All" | `permission_set_items` (`object`, `action`, `scope`) |
| Field rule | Field-level security | `field_rules` (`permission_set_id`, `object`, `field`, `access`) |
| Sensitivity class | Shield classification / HubSpot "sensitive data" | `field_definitions.sensitivity` |
| Sharing default | Org-wide default (OWD) | `object_definitions.sharing_default` |
| Team | Role hierarchy (one level) | `teams`, `memberships.team_ids`; records carry `team_id` |
| Manual share | Manual sharing | `record_shares` |
| Record type | Record type + sales process | `record_types`, `record_type_assignments`, `records.record_type_id` |

### 2.1 Roles and permission sets
- Roles and permission sets have the same shape (one table, `kind` = `role | set`), so the same code evaluates both.
- Each user has **exactly one role per tenant** and **zero or more sets**. Effective rights = role ∪ sets.
- **Additive only**: no "muting" sets that take rights away. Simpler to reason about and to test.
- Default roles (seeded per tenant): `owner`, `admin`, `sales_manager`, `sales_rep`, `read_only`, and the agent
  roles `agent_researcher`, `agent_drafter`, `agent_page_builder` (D8), `agent_schema_designer` (D36). Tenants may
  add their own roles and sets.
- Schema proposals (D21, D36): `schema:propose:all` lets an agent or MCP connection *propose* objects, fields and
  record types when its person may too; only `schema:admin` people approve; sharing defaults, sensitivity, AI
  exposure and AI guidance are never proposable.
- A tenant always keeps at least one `owner`; the last owner cannot be demoted or removed.
- **[new]** What each default role grants is in `packages/core/src/default-roles.ts` (Claude's proposal, awaiting
  Juan's review). Agent roles are *limits*: an Omy step gets the user's rights ∩ its agent role (§2.7).

### 2.2 Object permissions
`<object>:<action>:<scope>`, e.g. `deal:update:team`.
- **Actions**: `read`, `create`, `update`, `delete`, `share`, `approve`, `export`, `admin`. **`share` is new in D5**
  (today's code has the other seven).
- **Scopes**: `own` (records the user owns), `team` (records whose `team_id` is one of the user's teams), `all`
  (every record of that object in the tenant).
- An object permission is **required** to touch an object at all. A user with no `account:read:*` sees no accounts,
  even ones shared with them or covered by a public sharing default.
- `admin` (per object, or `*` for the tenant) manages roles, sets, field rules, record types and sharing defaults.

### 2.3 Sharing defaults (per object)
`object_definitions.sharing_default` is one of:

| Value | Who can read a record | Who can edit a record |
|---|---|---|
| `private` | owner + scope + shares | owner + scope + shares |
| `team_read` | + everyone in the record's team | owner + scope + shares |
| `tenant_read` | + everyone in the tenant | owner + scope + shares |
| `tenant_read_write` | everyone in the tenant | everyone in the tenant |

"Everyone" always means "everyone who also holds the object permission for that action" (2.2).
Defaults for standard objects: `private` for accounts, contacts, deals, activities and tasks; `tenant_read` for
pipelines and stages. Tenants change them with `admin`.
As built (B3): pipelines and stages are configuration rather than owned records, so their RLS is "readable with
`pipeline:read`, changed with `pipeline:admin`" (no owner, scope or shares).

### 2.4 Manual sharing (MVP, D5)
A user shares one record with **another user or a team**, giving **read** or **edit** access, optionally until a date.
- Table `record_shares`: `tenant_id, id, object_type, record_id, grantee_type ('user' | 'team'), grantee_id,
  access ('read' | 'edit'), granted_by, granted_at, expires_at (nullable), reason (nullable)`.
  Unique on `(tenant_id, object_type, record_id, grantee_type, grantee_id)`.
- **Who may share**: the record's owner, or anyone holding `<object>:share:<scope>` that covers the record.
- **No escalation**: you can grant only what you have. Granting `edit` needs edit access to the record yourself.
- **Field rules still apply** to the grantee: a share opens the *row*, never a hidden field.
- **Revoke**: the grantor, the record owner, or anyone with `share` on that record. Expired shares stop working at
  `expires_at` (checked in the policy) and a worker job deletes them later.
- **Ownership change** keeps existing shares (as Salesforce does with manual shares, Terr does not silently drop
  them); the new owner sees and can revoke them.
- **Every grant and revoke** goes through the command layer (`<object>.share`, `<object>.unshare`): audited in the hash
  chain and emitted as an outbox event (`record.shared`, `record.unshared`).
- **Not over MCP and not for Omy**: sharing changes who can see data, so it stays in the web UI. Agents can still read
  records shared with the user they act for (if their own role allows the read).
- **Not shareable to agents or OAuth clients** directly: grantees are users and teams only.
- Sharing rules (automatic "share all deals in stage X with team Y") remain **post-MVP**; they will write into the
  same `record_shares` table with a `rule_id`, so the policy below does not change.

**As built (B1, migration 0006, `packages/domain/src/sharing.ts`)** — two deviations, for Juan's review:
- *Who may share*: the caller needs an `<object>:share` permission whose scope covers the record; the record's
  owner is covered by `share:own`, which every default role that owns records holds. An owner whose role lacks
  any `share` permission cannot share (safer than an implicit owner right; tenants grant `share:own` if wanted).
- *Who sees share rows*: the grantee (user or team), the grantor, and anyone with `share` or read-all on that
  object. "Everyone who can see the record" would make the record policy and the share policy read each other
  (infinite recursion in RLS). A share row reveals a record id and a grantee, never the record's data.
- The command layer refuses `share`, `admin`, `approve` and (from B2) `delete` commands for any non-user or agent-limited actor, and
  `CommandRegistry.register` refuses to expose them over MCP (`HUMAN_ONLY_ACTIONS`).

### 2.5 Field rules and sensitivity
- `field_rules.access` = `hidden | read | edit`, attached to a role or set. Across a user's role and sets the **most
  permissive** rule wins (additive model).
- Defaults when an admin creates a field: `edit` for `owner`/`admin`, `read` for other roles, unless the admin
  chooses otherwise in the same step.
- **Sensitivity** (per field) adds limits on top:
  - `normal`: no extra limits.
  - `personal`: personal data under GDPR. Included in `dsr export`/`dsr erase`, never logged, MCP-visible only if
    `mcp_exposed` and the tenant opted in.
  - `restricted`: hidden by default for every role except `owner`/`admin`, **never** sent to MCP clients or LLMs
    regardless of role (database check constraint already enforces `not (restricted and mcp_exposed)`).
- Enforced in the **command layer**: reads strip hidden fields; writes touching non-`edit` fields fail with
  `forbidden`. Postgres cannot express per-user column rules (column privileges are per database role), so RLS does
  not cover fields. The MCP catalogue, `describe_schema` and proposal snapshots apply the same filter.

### 2.5a Custom objects (D19)
- A new custom object grants nothing: tenant admins (`*`) use it at once; everyone else, Omy's agent roles included,
  needs a role or permission set item for the object's api_name. A permission on the generic `record` name grants
  nothing: `record.*` commands check the object named in their input.
- `records` RLS uses the same helpers as standard objects with the row's `object_type`; dynamic checks
  (`app.record_visible`, `app.record_editable`, `app.can_grant`, the type conversion) filter `records` by object.

### 2.5b Preferences and tenant settings (D20)
- A member updates only their own `users` row and only `locale` / `timezone` (restrictive RLS policy + column
  grants). Human default roles hold `profile:update:own`; agent roles do not.
- Tenant settings (`default_locale`, `default_currency`) need tenant admin (`*:admin:all`), human only; RLS refuses
  the update for anyone else.

### 2.6 Record types
- `record_types` (0011): `tenant_id, id, object_type, api_name, label (translatable), description, active,
  pipeline_id (deals), picklist_values jsonb (custom picklist field → allowed values), required_fields text[], version`.
- `record_type_assignments`: which roles/sets may use a type, and each one's default type (role default first).
- Records carry `record_type_id` (nullable for objects without types). The command layer validates picklist values
  and required fields against the record's type, so every writer (UI, REST, MCP proposals, Omy) gets the same rules.
- Changing a record's type is an `update` that re-validates the whole record; otherwise a write is checked on the
  fields it touches (tightening a type spares existing records, D18). A deal type with a pipeline puts new deals in
  it; changing a deal to a type of another pipeline is refused until moving deals between pipelines exists (D18).
- Page layouts per record type arrive with the UI (milestone D).

### 2.6a Terr Pages (D6, D8)
Pages, widgets and actions (`docs/pages.md`) are a shareable object (`page`): sharing default `private`, manual shares
apply, `approve` = publish and place. An owner submits for review, and `approve` plus `share` can open an item to everyone (D49). A placed widget shows only to people who can read both the record and the widget. Page code reads and writes only through the bridge, **as the viewer**, so every rule here applies to what a
page shows; restricted fields are never returned to pages.

### 2.6b Call transcripts and meeting participants (D45, D46)

Verbatim speech is separate from the activity timeline. A person needs direct activity access through
the activity’s scope or sharing defaults, plus visibility of type, status and body. Linking another
record does not grant transcript access. Editing requires activity update and body edit access. A
download also checks activity export scope. Task links require visibility of both the transcript and
the task. [Call assistance](calls.md) uses local browser rules with no external agent access.

A human editor may separately invite a named guest in an opted-in workspace. The API checks
agreement, the daily reservation count and a configured caption duration before dispatch. The
provider receives the attendee link and an opaque ticket. It gets no CRM session or record access.
Signed status events use a private command registry. The system role can read only the fields
needed to route active tickets to the inviting member. Transcript writes recheck membership,
activity access, body edit rights and revision. No raw link, passcode, provider response, signed
download URL or caption text is written to the participant audit or outbox.

### 2.7 AI clients and agents
Effective rights of an MCP call or Omy step:
**(user's role ∪ sets) ∩ OAuth client scope / agent role ∩ MCP tool profile ∩ field sensitivity**.
- No tool for sharing, permission changes, deletes, merges, sends or exports (AGENTS.md rule 7).
- Agent writes follow the command's policy and usually become proposals (human-only approval). Who may approve,
  edits, conflicts and auditing: D32. MCP connections with direct writes (D39) skip the commands' default but not
  the tenant's `command_policies`; Omy always proposes.
- **Connections for apps (D50):** fixed `GET` requests to services an administrator chose, made by the API with a sealed key and typed values. See [pages.md](pages.md#apps).
- **Own AI model (D48):** a workspace admin's endpoint, sealed key, monthly token limit. Calls run through the AI egress policy below. See [own-ai-model.md](own-ai-model.md).
- **AI egress policy (D31, [new]):** tenant admins allow objects, fields (`ai_access`) and records
  (`ai_excluded`, excluded record types) for the `external` channel (MCP, API tokens, Omy's LLM payloads); people in
  the UI are unaffected. Enforced in the MCP catalogue, the command layer and RLS (`app.channel`). Built in C2
  (migration 0020); connection profiles per client follow with OAuth.

## 3. How a decision is made

For a **read** of record R of object O by user U:
1. Tenant matches (RLS, always).
2. U holds `O:read:<any scope>` (else: nothing).
3. Row reachable if **any** of: sharing default allows it (2.3); U's best read scope covers R (`all`; `team` and
   `R.team_id ∈ U.teams`; `own` and `R.owner_id = U`); an unexpired share to U or one of U's teams exists for R.
4. Fields: drop every field whose effective rule is `hidden`, and every `restricted` field on AI channels.

For a **write**: the same with `update` and `edit`, plus: every touched field must be `edit`; the record type's
picklist and required-field rules must hold; then the command's policy decides `auto` or `propose`.

The command layer computes this and returns clear errors. **RLS repeats steps 1-3** as a backstop, so a bug in the
app cannot return rows the user may not see.

Over HTTP (D24) the web UI calls `POST /api/commands/<name>` with its session cookie: the actor is the signed-in
person in their active tenant, with their membership re-read on every call; calls must come from Terr's own origin
(CSRF); there is no other write path. MCP and Omy reach the same commands with their own limits (C, E).
MCP (D33) calls `/mcp` with a bearer token (a personal access token, or an OAuth access token from Terr's own
authorization server, D34): the person behind it, capped by the token's profile and the AI policy; every write is a
proposal, unless the tenant allows direct writes and the person chose them for that connection (D39): then creates
and updates run at once as the person, audited with the client, except commands the tenant lists in
`command_policies`. Each token or connection can be narrower than its person (D35): some objects only, read instead of
propose, own or team records only (enforced in RLS too), an end date, proposals instead of direct writes; people
narrow or end them, never widen.
Switching MCP off stops them all. Every read by an agent or MCP client is audited with the client and the
record ids returned, never contents (D37).

Search (D25) follows the same rules: full text returns only readable rows and never searches a field the caller may
not see (weight groups); semantic vectors are visible only with their activity, restricted fields are never embedded,
and the worker reads activity text only for tenants that switched semantic search on.

GDPR (D26): `dsr.export` needs `contact:export` and is audited without its data; `dsr.erase` is for tenant admins
only and redacts every trace of the person in the audit log, events and proposals while the chain stays verifiable.

## 4. RLS shape (per shareable object)

The transaction context gains `app.team_ids` and `app.perms` (set by `withActor`, transaction-local):
```sql
-- helpers (sketch): app.has_perm('deal', 'read') -> best scope or null; app.team_ids() -> uuid[]
create policy deals_read on deals for select to terr_app using (
  tenant_id = app.tenant_id()
  and app.has_perm('deal', 'read') is not null
  and (
       app.has_perm('deal', 'read') = 'all'
    or (app.has_perm('deal', 'read') = 'team' and team_id = any (app.team_ids()))
    or owner_id = app.user_id()
    or app.sharing_default('deal') in ('tenant_read', 'tenant_read_write')
    or (app.sharing_default('deal') = 'team_read' and team_id = any (app.team_ids()))
    or exists (
      select 1 from record_shares s
      where s.tenant_id = deals.tenant_id and s.object_type = 'deal' and s.record_id = deals.id
        and (s.expires_at is null or s.expires_at > now())
        and ((s.grantee_type = 'user' and s.grantee_id = app.user_id())
          or (s.grantee_type = 'team' and s.grantee_id = any (app.team_ids())))
    )
  )
);
-- deals_update: same shape with 'update', share access = 'edit', and sharing_default = 'tenant_read_write'.
```
- Indexes: `record_shares (tenant_id, object_type, record_id)` and `(tenant_id, grantee_type, grantee_id)`.
- **Performance is NOT VERIFIED**: measure list queries with 10k+ records and 1k+ shares in milestone B before
  committing to this shape; the fallback is a materialised "visible ids" cache refreshed on change.
- `record_shares` itself is RLS-protected: a user sees shares on records they can see.
- **Database roles (D38):** `terr_app` (the api and worker: no superuser, no BYPASSRLS, so every policy applies),
  `terr_system` (sign-in and platform tables, no tenant rows: also no BYPASSRLS), `terr_owner` (migrations only;
  BYPASSRLS, because the SECURITY DEFINER functions it owns must look across tenants under FORCE RLS, and those
  functions filter by their own arguments). The api's startup self-check checks all three facts.

## 5. Tests each rule needs (blocking, real Postgres for rows; unit for fields)

| Rule | Test |
|---|---|
| Object permission required | No `account:read:*` → 0 rows, even with a share and `tenant_read` default |
| Scopes | `own` sees only owned; `team` sees team rows, not other teams'; `all` sees all |
| Sharing defaults | each of the four values, read and update, per object |
| Manual share (user, team) | grantee sees the row; non-grantee doesn't; team share follows team membership changes |
| Share access level | `read` share cannot update; `edit` share can |
| Share expiry | expired share grants nothing (policy), and the cleanup job removes it |
| No escalation | a user with read access cannot grant `edit`; a user without `share` cannot share |
| Share audit | grant and revoke appear in the audit chain and outbox |
| Shares not on MCP / Omy | no share tool in any MCP profile; Omy has no share command |
| Field rules | hidden field absent from REST, MCP, proposal snapshots; read-only write → `forbidden` |
| Most-permissive wins | role says `read`, set says `edit` → `edit` |
| Restricted | never in MCP or LLM payloads, even for `owner` |
| Record types | disallowed picklist value / missing required field → `validation_failed` for every caller |
| Last owner | cannot demote or remove the last `owner` |
| RLS backstop | with the command layer bypassed (direct SQL as `terr_app`), steps 1-3 still hold |

## 6. Build plan (where each piece lands)

| Piece | Milestone |
|---|---|
| `share` action in `@terr/core`, permission sets + items, field rules, `withActor` passing teams/perms | A (foundations) ✅ 2026-12-07 |
| Sharing defaults, scopes in RLS, `record_shares` + policies, share/unshare commands | B1 ✅ 2026-12-07 (accounts; each new object adds a line to `app.record_table` and the same policies) |
| Record types + validation | B (core domain) |
| Proposal snapshots and MCP filtering apply field rules and sensitivity | C (approvals + MCP) |
| Share dialog on records, "shared with me" list, admin screens for roles, sets, field rules, record types, sharing defaults | D (thin UI) |
| Sharing rules (automatic), multi-level role hierarchy, page layouts beyond one per record type | post-MVP |
