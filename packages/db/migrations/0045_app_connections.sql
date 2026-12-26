-- 0045 App connections (D50). An administrator describes an outside service and the exact requests apps may make to it.
-- The API calls it. Page code never learns the address or the key, which is sealed (AES-256-GCM, bound to this row).
create table app_connections (
  tenant_id   uuid not null references tenants(id),
  id          uuid not null,
  api_name    text not null check (api_name ~ '^[a-z][a-z0-9_]{0,40}$'),
  label       text not null check (length(label) between 1 and 120),
  base_url    text not null check (length(base_url) <= 500),
  auth        text not null check (auth in ('none', 'bearer', 'header')),
  header_name text check (header_name ~ '^[A-Za-z0-9-]{1,60}$'),
  key_enc     text,
  requests    jsonb not null check (jsonb_typeof(requests) = 'array' and pg_column_size(requests) < 65536),
  preview     boolean not null default false,
  enabled     boolean not null default true,
  version     integer not null default 1,
  updated_at  timestamptz not null default now(),
  updated_by  uuid not null,
  primary key (tenant_id, id),
  unique (tenant_id, api_name),
  check ((auth = 'none') = (key_enc is null)),
  check ((auth = 'header') = (header_name is not null))
);
alter table app_connections enable row level security;
alter table app_connections force row level security;
create policy app_connections_read on app_connections for select to terr_app
  using (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external() and app.perm_rank('page', 'read') > 0);
create policy app_connections_admin on app_connections for all to terr_app
  using (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external() and app.perm_rank('page', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.actor_type() = 'user' and not app.external() and app.perm_rank('page', 'admin') = 3);
grant select, insert, update, delete on app_connections to terr_app;
