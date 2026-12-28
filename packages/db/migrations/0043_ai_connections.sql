-- 0043 Bring your own model (D48). One OpenAI-compatible endpoint per workspace, chosen by an administrator. The key is
-- sealed by the API (AES-256-GCM, bound to the workspace). Calls keep token counts only, never a prompt or an answer.
create table ai_connections (
  tenant_id       uuid primary key references tenants(id),
  base_url        text not null check (length(base_url) <= 500),
  model           text not null check (length(model) between 1 and 200),
  key_enc         text,
  monthly_tokens  integer not null check (monthly_tokens between 1000 and 1000000000),
  enabled         boolean not null default false,
  version         integer not null default 1,
  updated_at      timestamptz not null default now(),
  updated_by      uuid not null
);
create table ai_calls (
  tenant_id   uuid not null references tenants(id),
  id          uuid not null,
  user_id     uuid not null,
  purpose     text not null check (purpose in ('test', 'draft')),
  -- Reserved before the call. The real count replaces it afterwards; without an answer the reservation stays counted.
  tokens      bigint not null check (tokens >= 0),
  settled     boolean not null default false,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index ai_calls_month on ai_calls (tenant_id, created_at);

alter table ai_connections enable row level security;
alter table ai_connections force row level security;
alter table ai_calls enable row level security;
alter table ai_calls force row level security;
create policy ai_connections_read on ai_connections for select to terr_app
  using (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external());
create policy ai_connections_admin on ai_connections for all to terr_app
  using (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external() and app.perm_rank('ai_policy', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external() and app.perm_rank('ai_policy', 'admin') = 3);
-- The monthly limit is shared, so everyone's counts are summed.
create policy ai_calls_read on ai_calls for select to terr_app
  using (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external());
create policy ai_calls_start on ai_calls for insert to terr_app
  with check (tenant_id = app.tenant_id() and user_id = app.user_id() and app.actor_type() = 'user' and not app.external());
create policy ai_calls_settle on ai_calls for update to terr_app
  using (tenant_id = app.tenant_id() and user_id = app.user_id() and not settled and app.actor_type() = 'user' and not app.external())
  with check (tenant_id = app.tenant_id() and user_id = app.user_id());
grant select, insert, update, delete on ai_connections to terr_app;
grant select, insert, update on ai_calls to terr_app;
