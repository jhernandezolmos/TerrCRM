-- 0010 custom fields (docs/domain-model.md §5, §7; D17): translatable labels, field types and options, a limit of
-- 200 custom fields per object, one GIN index on `custom` per record table, admin-only metadata writes, and type
-- changes that convert existing values (refused when any value cannot be converted).

-- Labels become {"en": ..., "es": ..., "de": ...} (D17).
alter table object_definitions alter column label type jsonb using jsonb_build_object('en', label);
alter table object_definitions add constraint object_definitions_label check (jsonb_typeof(label) = 'object');
alter table field_definitions alter column label type jsonb using jsonb_build_object('en', label);
alter table field_definitions
  add constraint field_definitions_label check (jsonb_typeof(label) = 'object'),
  add constraint field_definitions_api_name check (api_name ~ '^[a-z][a-z0-9_]*$'),
  add constraint field_definitions_type check (type in ('text', 'long_text', 'email', 'phone', 'url', 'number', 'currency',
    'date', 'datetime', 'boolean', 'picklist', 'multi_picklist', 'reference', 'user')),
  add column is_custom  boolean not null default true,      -- false: describes a standard column (sensitivity, labels)
  add column position   integer not null default 0,
  add column created_at timestamptz not null default now();
alter table object_definitions add constraint object_definitions_api_name check (api_name ~ '^[a-z][a-z0-9_]*$');

-- 200 custom fields per object (initial default, D17).
create or replace function app.field_limit() returns trigger language plpgsql as $$
begin
  if new.is_custom and (select count(*) from field_definitions
                         where tenant_id = new.tenant_id and object_id = new.object_id and is_custom) >= 200 then
    raise exception 'custom field limit reached (200 per object)' using errcode = 'program_limit_exceeded';
  end if;
  return new;
end
$$;
create trigger field_definitions_limit before insert on field_definitions for each row execute function app.field_limit();

-- One general index on custom values per record table (D17); per-field indexes only when a measured query needs one.
create index accounts_custom on accounts using gin (custom jsonb_path_ops);
create index contacts_custom on contacts using gin (custom jsonb_path_ops);
create index deals_custom on deals using gin (custom jsonb_path_ops);
create index activities_custom on activities using gin (custom jsonb_path_ops);
create index tasks_custom on tasks using gin (custom jsonb_path_ops);

-- Metadata: every member reads it (forms, validation); only `schema:admin` (all scope) changes it.
drop policy object_definitions_tenant on object_definitions;
drop policy field_definitions_tenant on field_definitions;
create policy object_definitions_read on object_definitions for select to terr_app using (tenant_id = app.tenant_id());
create policy object_definitions_admin on object_definitions for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3);
create policy field_definitions_read on field_definitions for select to terr_app using (tenant_id = app.tenant_id());
create policy field_definitions_admin on field_definitions for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3);

-- Record table of every object that has custom fields (standard objects now; custom objects join in B5c).
create or replace function app.object_table(obj text) returns text
  language sql immutable as $$
  select case obj when 'account' then 'accounts' when 'contact' then 'contacts' when 'deal' then 'deals'
                  when 'activity' then 'activities' when 'task' then 'tasks' end
$$;

-- Value conversion for a type change. Returns the converted jsonb, or NULL when the value cannot be converted.
-- Value shapes: text-like = string; number = number; currency = {"amount": "12.30", "currency": "EUR"};
-- date = "YYYY-MM-DD"; datetime = ISO string; boolean; picklist = option value; multi_picklist = [values];
-- reference / user = uuid string.
create or replace function app.convert_value(v jsonb, to_type text, options jsonb) returns jsonb
  language plpgsql immutable as $$
declare
  s text;
  allowed jsonb := coalesce((select jsonb_agg(o -> 'value') from jsonb_array_elements(coalesce(options -> 'values', '[]')) o), '[]');
  out jsonb;
begin
  if v is null or v = 'null'::jsonb then
    return 'null'::jsonb;
  end if;
  s := case jsonb_typeof(v)
         when 'string' then v #>> '{}'
         when 'array' then (select string_agg(x, ', ') from jsonb_array_elements_text(v) x)
         when 'object' then concat_ws(' ', v ->> 'amount', v ->> 'currency')
         else v::text end;
  case to_type
    when 'text', 'long_text', 'phone' then
      return to_jsonb(s);
    when 'email' then
      return case when s ~ '^[^@\s]+@[^@\s]+$' then to_jsonb(s) end;
    when 'url' then
      return case when s ~* '^https?://\S+$' then to_jsonb(s) end;
    when 'number' then
      if jsonb_typeof(v) = 'number' then return v; end if;
      if jsonb_typeof(v) = 'object' then s := v ->> 'amount'; end if;
      return case when s ~ '^-?\d+(\.\d+)?$' then to_jsonb(s::numeric) end;
    when 'currency' then
      if jsonb_typeof(v) = 'object' then return v; end if;
      if s !~ '^\d+(\.\d{1,2})?$' or coalesce(options ->> 'currency', '') = '' then return null; end if;
      return jsonb_build_object('amount', to_char(s::numeric, 'FM9999999999999990.00'), 'currency', options ->> 'currency');
    when 'date' then
      if s !~ '^\d{4}-\d{2}-\d{2}' then return null; end if;
      begin
        return to_jsonb(left(s, 10)::date::text);
      exception when others then
        return null;
      end;
    when 'datetime' then
      begin
        if s ~ '^\d{4}-\d{2}-\d{2}$' then
          return to_jsonb(to_char(s::date, 'YYYY-MM-DD') || 'T00:00:00Z');
        end if;
        perform s::timestamptz;
        return case when s ~ '^\d{4}-\d{2}-\d{2}T' then to_jsonb(s) end;
      exception when others then
        return null;
      end;
    when 'boolean' then
      return case lower(s) when 'true' then 'true'::jsonb when 'yes' then 'true'::jsonb when '1' then 'true'::jsonb
                           when 'false' then 'false'::jsonb when 'no' then 'false'::jsonb when '0' then 'false'::jsonb end;
    when 'picklist' then
      if jsonb_typeof(v) = 'array' then
        if jsonb_array_length(v) <> 1 then return null; end if;
        v := v -> 0;
        s := v #>> '{}';
      end if;
      return case when allowed @> jsonb_build_array(s) then to_jsonb(s) end;
    when 'multi_picklist' then
      out := case when jsonb_typeof(v) = 'array' then v else jsonb_build_array(s) end;
      return case when allowed @> out then out end;
    when 'reference', 'user' then
      return case when s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then to_jsonb(lower(s)) end;
    else
      return null;
  end case;
end
$$;

-- Converts one custom field in every row of its table, whoever can see them (a type change applies to the whole
-- tenant), or changes nothing and reports how many values cannot be converted. Callers must hold schema:admin.
-- Converted rows get a new version, so in-flight edits based on the old value conflict instead of overwriting.
create or replace function app.convert_custom_field(obj text, field text, to_type text, options jsonb)
  returns table (converted integer, failed integer)
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  tbl text := app.object_table(obj);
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
                    and app.convert_value(custom -> $1, $2, $3) is null', tbl)
    into bad using field, to_type, options;
  if bad > 0 then
    return query select 0, bad;
    return;
  end if;
  execute format('update %I set custom = jsonb_set(custom, array[$1], app.convert_value(custom -> $1, $2, $3)),
                    version = version + 1, updated_at = now()
                  where tenant_id = app.tenant_id() and custom ? $1
                    and custom -> $1 is distinct from app.convert_value(custom -> $1, $2, $3)', tbl)
    using field, to_type, options;
  get diagnostics done = row_count;
  return query select done, 0;
end
$$;
revoke all on function app.convert_custom_field(text, text, text, jsonb) from public;
grant execute on function app.convert_custom_field(text, text, text, jsonb) to terr_app;

-- Owner-role policies so the definer function works when the migration owner (not a superuser) runs it.
create policy accounts_owner_convert on accounts for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy contacts_owner_convert on contacts for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy deals_owner_convert on deals for update to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy activities_owner_convert on activities for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy tasks_owner_convert on tasks for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
