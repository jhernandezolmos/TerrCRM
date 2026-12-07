-- 0012 custom objects (docs/domain-model.md §5, D17, D19): an admin defines an object (object_definitions with
-- is_custom); its records live in one shared table, `records`, keyed by the object's api_name, with the same owner /
-- team / sharing / record type / custom-field model and the same RLS helpers as standard objects. `record_links`
-- relate records of any objects (one end custom). Activities and tasks can be linked to custom records (D19).
-- Access starts with tenant admins only: other roles need a permission set item for the object (D19).

-- Names a custom object may not take (standard objects, command namespaces, future standard objects).
create or replace function app.reserved_object_name(n text) returns boolean
  language sql immutable as $$
  select n = any (array['account', 'contact', 'deal', 'activity', 'task', 'record', 'object', 'field', 'record_type',
                        'pipeline', 'stage', 'schema', 'share', 'user', 'team', 'role', 'permission_set', 'tenant',
                        'proposal', 'audit', 'webhook', 'page', 'lead', 'product', 'quote', 'email', 'note', 'call',
                        'meeting', 'file', 'search', 'import', 'export'])
$$;
alter table object_definitions add constraint object_definitions_reserved check (not is_custom or not app.reserved_object_name(api_name));

-- 50 custom objects per tenant (initial default, D17).
create or replace function app.object_limit() returns trigger language plpgsql as $$
begin
  if new.is_custom and (select count(*) from object_definitions where tenant_id = new.tenant_id and is_custom) >= 50 then
    raise exception 'custom object limit reached (50 per tenant)' using errcode = 'program_limit_exceeded';
  end if;
  return new;
end
$$;
create trigger object_definitions_limit before insert on object_definitions for each row execute function app.object_limit();
-- api_name and is_custom never change (records, permissions and field rules refer to the name).
create or replace function app.object_immutable() returns trigger language plpgsql as $$
begin
  if new.api_name <> old.api_name or new.is_custom <> old.is_custom then
    raise exception 'object api_name and is_custom cannot change' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger object_definitions_immutable before update on object_definitions for each row execute function app.object_immutable();

create table records (
  tenant_id       uuid not null references tenants(id),
  id              uuid not null,
  object_type     text not null,
  name            text not null check (length(trim(name)) > 0),
  owner_id        uuid not null,
  team_id         uuid,
  record_type_id  uuid,
  custom          jsonb not null default '{}' check (jsonb_typeof(custom) = 'object'),
  version         integer not null default 1,
  external_id     text,
  source          text,
  created_at      timestamptz not null default now(),
  created_by      uuid,
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  deleted_at      timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, object_type) references object_definitions (tenant_id, api_name),
  foreign key (tenant_id, team_id) references teams (tenant_id, id),
  foreign key (tenant_id, record_type_id) references record_types (tenant_id, id)
);
create index records_object on records (tenant_id, object_type, id);
create index records_owner on records (tenant_id, object_type, owner_id);
create index records_team on records (tenant_id, object_type, team_id) where team_id is not null;
create unique index records_external on records (tenant_id, object_type, source, external_id) where external_id is not null;
create index records_custom on records using gin (custom jsonb_path_ops);

-- Only custom objects keep their records here; a record never changes object.
create or replace function app.records_object_check() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.object_type <> old.object_type then
    raise exception 'a record cannot change object' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from object_definitions where tenant_id = new.tenant_id and api_name = new.object_type and is_custom) then
    raise exception 'not a custom object' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger records_object before insert or update of object_type on records for each row execute function app.records_object_check();

-- Record types: any object (custom ones included); the records table takes the object from the row.
alter table record_types drop constraint record_types_object_type_check;
alter table record_types add constraint record_types_object_type check (object_type ~ '^[a-z][a-z0-9_]*$');
create or replace function app.record_type_matches() returns trigger language plpgsql as $$
declare
  obj text;
begin
  if tg_nargs > 0 then
    obj := tg_argv[0];
  else
    obj := new.object_type;
  end if;
  if new.record_type_id is not null and not exists (
       select 1 from record_types where tenant_id = new.tenant_id and id = new.record_type_id and object_type = obj) then
    raise exception 'record type belongs to another object' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger records_record_type before insert or update of record_type_id, object_type on records
  for each row execute function app.record_type_matches();

-- Object -> record table. Standard objects map to their own table, custom objects to `records` (callers then filter
-- on object_type: see app.object_filter). Unknown names map to NULL.
create or replace function app.object_table(obj text) returns text
  language sql stable as $$
  select case obj when 'account' then 'accounts' when 'contact' then 'contacts' when 'deal' then 'deals'
                  when 'activity' then 'activities' when 'task' then 'tasks'
                  else (select 'records' from object_definitions where tenant_id = app.tenant_id() and api_name = obj and is_custom) end
$$;
-- Records that can be shared and linked to: accounts, contacts, deals and custom objects.
create or replace function app.record_table(obj text) returns text
  language sql stable as $$
  select case when obj in ('activity', 'task') then null else app.object_table(obj) end
$$;
-- Extra condition for dynamic SQL on a record table: custom records must belong to the object asked for, or a
-- record of one object could be checked under another object's permissions.
create or replace function app.object_filter(obj text) returns text
  language sql stable as $$
  select case when app.object_table(obj) = 'records' then format(' and object_type = %L', obj) else '' end
$$;

create or replace function app.record_visible(obj text, rid uuid) returns boolean
  language plpgsql stable as $$
declare
  tbl text := app.record_table(obj);
  ok boolean;
begin
  if tbl is null then
    return false;
  end if;
  execute format('select exists (select 1 from %I where tenant_id = app.tenant_id() and id = $1 and deleted_at is null%s)', tbl, app.object_filter(obj))
    into ok using rid;
  return ok;
end
$$;

-- May the caller edit this record (visible, not deleted, app.can_edit)? Used by record_links.
create or replace function app.record_editable(obj text, rid uuid) returns boolean
  language plpgsql stable as $$
declare
  tbl text := app.record_table(obj);
  ok boolean;
begin
  if tbl is null then
    return false;
  end if;
  execute format('select app.can_edit($2, id, owner_id, team_id) from %I where tenant_id = app.tenant_id() and id = $1 and deleted_at is null%s',
                 tbl, app.object_filter(obj))
    into ok using rid, obj;
  return coalesce(ok, false);
end
$$;

create or replace function app.can_grant(obj text, rid uuid, acc text) returns boolean
  language plpgsql stable as $$
declare
  tbl text := app.record_table(obj);
  ok boolean;
begin
  if tbl is null then
    return false;
  end if;
  execute format(
    'select (case app.perm_rank($2, ''share'') when 3 then true
                                              when 2 then team_id = any (app.team_ids())
                                              when 1 then owner_id = app.user_id()
                                              else false end)
            and ($3 = ''read'' or app.can_edit($2, id, owner_id, team_id))
       from %I where tenant_id = app.tenant_id() and id = $1%s', tbl, app.object_filter(obj))
    into ok using rid, obj, acc;
  return coalesce(ok, false);
end
$$;

-- Type conversion of a custom field (0010) touches only the object's own records.
create or replace function app.convert_custom_field(obj text, field text, to_type text, options jsonb)
  returns table (converted integer, failed integer)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  tbl text := app.object_table(obj);
  flt text := app.object_filter(obj);
  bad integer;
  done integer;
begin
  if app.perm_rank('schema', 'admin') < 3 then
    raise exception 'schema admin required' using errcode = 'insufficient_privilege';
  end if;
  if tbl is null or field !~ '^[a-z][a-z0-9_]*$' then
    raise exception 'unknown object or field' using errcode = 'invalid_parameter_value';
  end if;
  execute format('select count(*) from %I where tenant_id = app.tenant_id() and custom ? $1
                    and app.convert_value(custom -> $1, $2, $3) is null%s', tbl, flt)
    into bad using field, to_type, options;
  if bad > 0 then
    return query select 0, bad;
    return;
  end if;
  execute format('update %I set custom = jsonb_set(custom, array[$1], app.convert_value(custom -> $1, $2, $3)),
                    version = version + 1, updated_at = now()
                  where tenant_id = app.tenant_id() and custom ? $1
                    and custom -> $1 is distinct from app.convert_value(custom -> $1, $2, $3)%s', tbl, flt)
    using field, to_type, options;
  get diagnostics done = row_count;
  return query select done, 0;
end
$$;
revoke all on function app.convert_custom_field(text, text, text, jsonb) from public;
grant execute on function app.convert_custom_field(text, text, text, jsonb) to terr_app;

alter table records enable row level security;
alter table records force row level security;
create policy records_read on records for select to terr_app
  using (tenant_id = app.tenant_id() and app.can_read(object_type, id, owner_id, team_id));
create policy records_insert on records for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.can_create(object_type, owner_id, team_id));
create policy records_update on records for update to terr_app
  using (tenant_id = app.tenant_id() and app.can_edit(object_type, id, owner_id, team_id))
  with check (tenant_id = app.tenant_id() and app.can_edit(object_type, id, owner_id, team_id));
-- The conversion runs as the owner role: it must see object definitions to find a custom object's records.
create policy object_definitions_owner_read on object_definitions for select to terr_owner using (tenant_id = app.tenant_id());
create policy records_owner_convert on records for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
grant select, insert, update on records to terr_app;

-- Activities and tasks can sit on custom records too (D19); app.record_visible decides what exists.
alter table activity_links drop constraint activity_links_object_type_check;
alter table activity_links add constraint activity_links_object_type check (object_type ~ '^[a-z][a-z0-9_]*$');
alter table task_links drop constraint task_links_object_type_check;
alter table task_links add constraint task_links_object_type check (object_type ~ '^[a-z][a-z0-9_]*$');

-- Relations between records (one end a custom record; checked in the command layer). Visible when both ends are;
-- written by whoever may edit the `from` record and see the `to` record.
create table record_links (
  tenant_id    uuid not null references tenants(id),
  from_object  text not null check (from_object ~ '^[a-z][a-z0-9_]*$'),
  from_id      uuid not null,
  to_object    text not null check (to_object ~ '^[a-z][a-z0-9_]*$'),
  to_id        uuid not null,
  relation     text not null default 'related' check (relation ~ '^[a-z][a-z0-9_]*$'),
  created_at   timestamptz not null default now(),
  created_by   uuid,
  primary key (tenant_id, from_object, from_id, to_object, to_id, relation),
  check (from_id <> to_id)
);
create index record_links_to on record_links (tenant_id, to_object, to_id);

alter table record_links enable row level security;
alter table record_links force row level security;
create policy record_links_read on record_links for select to terr_app
  using (tenant_id = app.tenant_id() and app.record_visible(from_object, from_id) and app.record_visible(to_object, to_id));
create policy record_links_insert on record_links for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.record_editable(from_object, from_id) and app.record_visible(to_object, to_id));
create policy record_links_delete on record_links for delete to terr_app
  using (tenant_id = app.tenant_id() and app.record_editable(from_object, from_id));
grant select, insert, delete on record_links to terr_app;
