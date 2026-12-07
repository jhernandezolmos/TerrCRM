-- 0004 access model (D5, docs/security-model.md §2.1, §2.2, §2.5): roles + additive permission sets,
-- object permissions (object x action x scope), field rules, and "a tenant always keeps an owner".
-- Roles and sets share one table (kind = role | set) so the same code evaluates both.
-- Items reference objects and fields by api_name (stable across sandboxes and change sets, D11).
-- Sharing defaults, record_shares and record types arrive in milestone B.

create table permission_sets (
  tenant_id   uuid not null references tenants(id),
  id          uuid not null,
  api_name    text not null check (api_name ~ '^[a-z][a-z0-9_]*$'),
  kind        text not null check (kind in ('role', 'set')),
  label       jsonb not null,                -- translatable: {"en": ..., "es": ..., "de": ...} (D10)
  description text,
  is_system   boolean not null default false, -- seeded default; api_name and kind cannot change
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, api_name)
);

create table permission_set_items (
  tenant_id         uuid not null,
  permission_set_id uuid not null,
  object            text not null check (object = '*' or object ~ '^[a-z][a-z0-9_]*$'),
  action            text not null check (action in ('read', 'create', 'update', 'delete', 'share', 'approve', 'export', 'admin')),
  scope             text not null check (scope in ('own', 'team', 'all')),
  primary key (tenant_id, permission_set_id, object, action),
  foreign key (tenant_id, permission_set_id) references permission_sets (tenant_id, id) on delete cascade
);

create table field_rules (
  tenant_id         uuid not null,
  permission_set_id uuid not null,
  object            text not null check (object ~ '^[a-z][a-z0-9_]*$'),
  field             text not null check (field ~ '^[a-z][a-z0-9_]*$'),
  access            text not null check (access in ('hidden', 'read', 'edit')),
  primary key (tenant_id, permission_set_id, object, field),
  foreign key (tenant_id, permission_set_id) references permission_sets (tenant_id, id) on delete cascade
);

create table user_permission_sets (
  tenant_id         uuid not null,
  user_id           uuid not null,
  permission_set_id uuid not null,
  granted_by        uuid,
  granted_at        timestamptz not null default now(),
  primary key (tenant_id, user_id, permission_set_id),
  foreign key (tenant_id, user_id) references memberships (tenant_id, user_id) on delete cascade,
  foreign key (tenant_id, permission_set_id) references permission_sets (tenant_id, id) on delete cascade
);

-- A membership's role is a permission set of kind 'role', by api_name.
alter table memberships
  add constraint memberships_role_fk foreign key (tenant_id, role) references permission_sets (tenant_id, api_name);

create or replace function app.check_role_kind() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from permission_sets where tenant_id = new.tenant_id and api_name = new.role and kind = 'role') then
    raise exception 'membership role % is not a role', new.role using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger memberships_role_kind before insert or update of role on memberships
  for each row execute function app.check_role_kind();

-- Sets granted to users are sets, not roles (one role per user lives on memberships).
create or replace function app.check_set_kind() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from permission_sets where tenant_id = new.tenant_id and id = new.permission_set_id and kind = 'set') then
    raise exception 'only permission sets of kind set can be granted' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger user_permission_sets_kind before insert or update on user_permission_sets
  for each row execute function app.check_set_kind();

-- §2.1: the last owner cannot be demoted or removed. Lock the tenant's owners first, so two concurrent
-- demotions cannot both see "another owner exists".
create or replace function app.keep_last_owner() returns trigger language plpgsql as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    perform 1 from memberships where tenant_id = old.tenant_id and role = 'owner' for update;
    if not exists (select 1 from memberships where tenant_id = old.tenant_id and role = 'owner' and user_id <> old.user_id) then
      raise exception 'a tenant must keep at least one owner' using errcode = 'check_violation';
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger memberships_keep_owner before update of role or delete on memberships
  for each row execute function app.keep_last_owner();

-- System roles keep their identity.
create or replace function app.protect_system_sets() returns trigger language plpgsql as $$
begin
  if old.is_system and (tg_op = 'DELETE' or new.api_name <> old.api_name or new.kind <> old.kind or not new.is_system) then
    raise exception 'system role % cannot be renamed, re-kinded or deleted', old.api_name using errcode = 'check_violation';
  end if;
  return coalesce(new, old);
end $$;
create trigger permission_sets_protect_system before update or delete on permission_sets
  for each row execute function app.protect_system_sets();

do $$
declare t text;
begin
  foreach t in array array['permission_sets', 'permission_set_items', 'field_rules', 'user_permission_sets'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I to terr_app using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id())', t || '_tenant', t);
    -- Writes come only through admin commands (milestone B); RLS keeps them inside the tenant.
    execute format('grant select, insert, update, delete on %I to terr_app', t);
  end loop;
end $$;
grant delete on memberships to terr_app;

-- RLS context for scopes (milestone B policies read it): the acting user's teams.
create or replace function app.team_ids() returns uuid[]
  language sql stable as $$ select coalesce(nullif(current_setting('app.team_ids', true), '')::uuid[], '{}') $$;
