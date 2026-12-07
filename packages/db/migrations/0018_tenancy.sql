-- 0018 Tenancy (docs/tenancy-and-sandboxes.md §3-§5, §8; D11, D27): tenant kind and status, the starter template a
-- tenant began from, per-tenant limits set by the platform operator, platform admins (outside every tenant), a log of
-- operator actions, and configuration snapshots taken before every `config.apply`.

alter table tenants
  add column kind              text not null default 'production' check (kind in ('production', 'sandbox')),
  add column parent_tenant_id  uuid references tenants(id),
  add column status            text not null default 'active' check (status in ('active', 'suspended', 'deleting')),
  add column template          text check (template ~ '^[a-z][a-z0-9-]*$'),
  add column template_version  integer,
  add constraint tenants_sandbox_parent check ((kind = 'sandbox') = (parent_tenant_id is not null));
-- The operator (terr_system) changes status and template; nothing in a tenant can (no grant to terr_app).
grant update (status, template, template_version, mcp_enabled) on tenants to terr_system;
grant insert on tenants to terr_system;

-- Limits per tenant (null value = no limit). Values are initial choices of the operator, not measured.
create table tenant_limits (
  tenant_id   uuid not null references tenants(id),
  name        text not null check (name in ('users', 'custom_objects', 'storage_mb', 'mcp_calls_per_minute', 'llm_tokens_per_month', 'sandboxes', 'pages')),
  value       bigint check (value >= 0),
  set_by      uuid not null,
  set_at      timestamptz not null default now(),
  primary key (tenant_id, name)
);
alter table tenant_limits enable row level security;
alter table tenant_limits force row level security;
create policy tenant_limits_read on tenant_limits for select to terr_app using (tenant_id = app.tenant_id());
grant select on tenant_limits to terr_app;
create policy tenant_limits_system on tenant_limits for all to terr_system using (true) with check (true);
grant select, insert, update, delete on tenant_limits to terr_system;
-- The owner role reads limits for the checks below (they run in the caller's tenant).
create policy tenant_limits_owner_read on tenant_limits for select to terr_owner using (tenant_id = app.tenant_id());

-- The `users` limit: a tenant cannot have more members than allowed.
create function app.check_user_limit() returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  lim bigint;
  n bigint;
begin
  select value into lim from tenant_limits where tenant_id = new.tenant_id and name = 'users';
  if lim is not null then
    select count(*) into n from memberships where tenant_id = new.tenant_id;
    if n >= lim then
      raise exception 'the tenant has reached its limit of % users', lim using errcode = '54000';
    end if;
  end if;
  return new;
end $$;
create policy memberships_owner_seed on memberships for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create trigger memberships_user_limit before insert on memberships for each row execute function app.check_user_limit();

-- Platform admins: people who run the platform. No tenant column; only terr_system reads it.
create table platform_admins (
  user_id     uuid primary key references users(id),
  granted_at  timestamptz not null default now(),
  granted_by  uuid references users(id)
);
alter table platform_admins enable row level security;
alter table platform_admins force row level security;
create policy platform_admins_system on platform_admins for all to terr_system using (true) with check (true);
grant select, insert, delete on platform_admins to terr_system;

-- What the operator did (append-only).
create table platform_events (
  id           uuid primary key,
  at           timestamptz not null default now(),
  operator_id  uuid not null,
  action       text not null check (action in ('tenant.create', 'tenant.suspend', 'tenant.resume', 'tenant.limit', 'platform_admin.grant', 'platform_admin.revoke')),
  tenant_id    uuid references tenants(id),
  details      jsonb not null default '{}'
);
alter table platform_events enable row level security;
alter table platform_events force row level security;
create policy platform_events_system on platform_events for all to terr_system using (true) with check (true);
grant select, insert on platform_events to terr_system;

-- Configuration snapshots: the whole bundle before each apply (and later baselines/backups, milestone S).
create table config_snapshots (
  tenant_id   uuid not null references tenants(id),
  id          uuid not null,
  hash        text not null check (hash ~ '^[0-9a-f]{64}$'),
  bundle      jsonb not null,
  reason      text not null check (reason in ('baseline', 'before_apply', 'backup')),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id)
);
alter table config_snapshots enable row level security;
alter table config_snapshots force row level security;
-- Configuration is admin business: tenant admins read and write snapshots.
create policy config_snapshots_admin on config_snapshots for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('tenant', 'admin') > 0)
  with check (tenant_id = app.tenant_id() and app.perm_rank('tenant', 'admin') > 0);
grant select, insert on config_snapshots to terr_app;

-- A new tenant's roles and first owner (the operator CLI, terr_system): runs as the owner role inside the new tenant
-- only. `roles` is the platform's default role list: [{apiName, label, description, permissions: ["obj:action:scope"]}].
create policy permission_sets_owner_seed on permission_sets for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy permission_set_items_owner_seed on permission_set_items for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create function app.seed_tenant(p_tenant uuid, p_owner uuid, p_roles jsonb) returns void
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  r jsonb;
  ps uuid;
  p text;
begin
  perform set_config('app.tenant_id', p_tenant::text, true);
  if exists (select 1 from memberships where tenant_id = p_tenant) or exists (select 1 from permission_sets where tenant_id = p_tenant) then
    raise exception 'tenant is already set up' using errcode = '23505';
  end if;
  for r in select * from jsonb_array_elements(p_roles) loop
    ps := uuidv7();
    insert into permission_sets (tenant_id, id, api_name, kind, label, description, is_system)
      values (p_tenant, ps, r->>'apiName', 'role', r->'label', r->>'description', true);
    for p in select * from jsonb_array_elements_text(r->'permissions') loop
      insert into permission_set_items (tenant_id, permission_set_id, object, action, scope)
        values (p_tenant, ps, split_part(p, ':', 1), split_part(p, ':', 2), split_part(p, ':', 3));
    end loop;
  end loop;
  insert into memberships (tenant_id, user_id, role) values (p_tenant, p_owner, 'owner');
  perform set_config('app.tenant_id', '', true);
end $$;
revoke all on function app.seed_tenant(uuid, uuid, jsonb) from public;
grant execute on function app.seed_tenant(uuid, uuid, jsonb) to terr_system;
