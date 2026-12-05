-- 0001 platform: tenancy helpers, tenants/users/memberships, metadata, audit, outbox, proposals.
-- Hand-reviewed SQL. Runs as terr_owner. Roles terr_owner / terr_app / terr_system are created
-- by docker/postgres/initdb (cluster-level, with passwords from env), never here.
-- Rule: every table with tenant_id has ENABLE + FORCE ROW LEVEL SECURITY. No context = no rows.

create extension if not exists vector;

create schema if not exists app;

create or replace function app.tenant_id() returns uuid
  language sql stable as $$ select nullif(current_setting('app.tenant_id', true), '')::uuid $$;
create or replace function app.user_id() returns uuid
  language sql stable as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
create or replace function app.actor_type() returns text
  language sql stable as $$ select nullif(current_setting('app.actor_type', true), '') $$;

grant usage on schema app to terr_app, terr_system;

-- Tenants --------------------------------------------------------------------------------------
create table tenants (
  id            uuid primary key,
  name          text not null,
  mcp_enabled   boolean not null default false,      -- MCP disabled per tenant by default (§15.2)
  mcp_beta_tools boolean not null default false,     -- beta tools hidden unless opted in (§15.6)
  created_at    timestamptz not null default now()
);
alter table tenants enable row level security;
alter table tenants force row level security;
create policy tenant_self on tenants to terr_app using (id = app.tenant_id());
create policy tenant_system on tenants to terr_system using (true);

-- Users are global identities; memberships bind them to tenants ---------------------------------
create table users (
  id          uuid primary key,
  email       text not null unique,
  display_name text not null,
  created_at  timestamptz not null default now()
);

create table memberships (
  tenant_id  uuid not null references tenants(id),
  user_id    uuid not null references users(id),
  role       text not null,
  team_ids   uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
alter table memberships enable row level security;
alter table memberships force row level security;
create policy memberships_tenant on memberships to terr_app
  using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());

alter table users enable row level security;
alter table users force row level security;
create policy users_visible on users to terr_app using (
  id = app.user_id()
  or exists (select 1 from memberships m where m.user_id = users.id and m.tenant_id = app.tenant_id())
);

-- Metadata-driven custom fields (sensitivity + ai_guidance from §15.4) -------------------------
create table object_definitions (
  tenant_id    uuid not null references tenants(id),
  id           uuid not null,
  api_name     text not null,
  label        text not null,
  is_custom    boolean not null default false,
  audit_logged boolean not null default true,
  mcp_exposed  boolean not null default false,
  ai_guidance  text,
  version      integer not null default 1,
  primary key (tenant_id, id),
  unique (tenant_id, api_name)
);

create table field_definitions (
  tenant_id    uuid not null,
  id           uuid not null,
  object_id    uuid not null,
  api_name     text not null,
  label        text not null,
  type         text not null,
  options      jsonb,
  required     boolean not null default false,
  default_value jsonb,
  mcp_exposed  boolean not null default false,
  sensitivity  text not null default 'normal' check (sensitivity in ('normal', 'personal', 'restricted')),
  ai_guidance  text,
  version      integer not null default 1,
  primary key (tenant_id, id),
  unique (tenant_id, object_id, api_name),
  foreign key (tenant_id, object_id) references object_definitions (tenant_id, id),
  -- restricted fields are NEVER MCP-exposed, regardless of role (§15.4)
  check (not (sensitivity = 'restricted' and mcp_exposed))
);

-- First core object (the rest arrive in milestone B) ------------------------------------------
create table accounts (
  tenant_id   uuid not null references tenants(id),
  id          uuid not null,
  name        text not null,
  website     text,
  owner_id    uuid,
  team_id     uuid,
  custom      jsonb not null default '{}',
  version     integer not null default 1,
  external_id text,
  source      text,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  updated_at  timestamptz not null default now(),
  updated_by  uuid,
  deleted_at  timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, source, external_id)
);

-- Proposals (§15.1) -----------------------------------------------------------------------------
create table agent_proposals (
  tenant_id            uuid not null references tenants(id),
  id                   uuid not null,
  principal_id         uuid not null,
  on_behalf_of_user_id uuid,
  client_id            text,
  agent_id             text,
  command              text not null,
  target_object        text not null,
  target_id            uuid,
  arguments            jsonb not null,
  snapshot             jsonb not null default '{}',
  summary              text not null check (summary <> '' and position(E'\n' in summary) = 0),
  status               text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'executed', 'failed', 'conflict', 'expired')),
  decided_by           uuid,
  decided_at           timestamptz,
  feedback             text,
  created_at           timestamptz not null default now(),
  expires_at           timestamptz not null,
  primary key (tenant_id, id)
);

-- Hash-chained, append-only audit log ------------------------------------------------------------
create table audit_log (
  tenant_id   uuid not null references tenants(id),
  seq         bigint not null,
  at          timestamptz not null default now(),
  user_id     uuid,
  actor_type  text not null,
  client_id   text,
  agent_id    text,
  proposal_id uuid,
  command     text not null,
  object_type text not null,
  data        jsonb not null,
  prev_hash   text not null,
  hash        text not null,
  primary key (tenant_id, seq)
);

-- Transactional outbox ---------------------------------------------------------------------------
create table outbox (
  tenant_id     uuid not null references tenants(id),
  id            uuid not null,
  type          text not null,
  payload       jsonb not null,
  created_at    timestamptz not null default now(),
  dispatched_at timestamptz,
  attempts      integer not null default 0,
  primary key (tenant_id, id)
);
create index outbox_pending on outbox (created_at) where dispatched_at is null;

-- RLS on every tenant table ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['object_definitions', 'field_definitions', 'accounts', 'agent_proposals', 'audit_log', 'outbox'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I to terr_app using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id())', t || '_tenant', t);
  end loop;
end $$;

-- terr_system: outbox dispatch, audit verify, proposal expiry (explicit policies, no BYPASSRLS)
create policy outbox_system on outbox to terr_system using (true) with check (true);
create policy audit_system on audit_log to terr_system using (true);
create policy proposals_system on agent_proposals to terr_system using (true) with check (true);

-- Grants (least privilege; audit_log is append-only for the app) -------------------------------
grant select on tenants to terr_app;
grant select, insert, update on users, memberships, object_definitions, field_definitions, accounts, agent_proposals to terr_app;
grant select, insert on audit_log, outbox to terr_app;
grant select on tenants to terr_system;
grant select, update on outbox, agent_proposals to terr_system;
grant select on audit_log to terr_system;
