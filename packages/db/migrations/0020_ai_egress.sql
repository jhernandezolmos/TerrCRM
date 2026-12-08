-- 0020 AI egress policy (C2, D31). Tenant admins decide what reaches the external channel: MCP clients, API tokens
-- and Omy (whatever it sends to an LLM). People in the UI are not affected. Everything here only removes access.
--   * ai_object_policies: per object `none` (invisible to AI) / `read` (no proposals) / `propose` (the default:
--     an object without a row is allowed, Juan 2026-12-08).
--   * ai_field_blocks: fields (standard or custom) that never reach AI. Default: allowed. `restricted` fields never
--     reach AI anyway; `personal` fields only when tenant_ai_settings.personal_data is on.
--   * ai_exclusions: single records people keep away from AI; record_types.ai_excluded: whole record types.
-- The command layer enforces all of it (field and object rules live there); RLS is the backstop for records:
-- restrictive policies hide excluded records, records of excluded types or of objects set to `none`, and
-- activities and tasks linked to any of those, whenever app.channel = 'external'.

create or replace function app.external() returns boolean
  language sql stable as $$ select coalesce(current_setting('app.channel', true), '') = 'external' $$;
create or replace function app.ai_denied_objects() returns text[]
  language sql stable as $$ select coalesce(nullif(current_setting('app.ai_denied', true), ''), '{}')::text[] $$;

-- Policy tables -------------------------------------------------------------------------------------------------
create table ai_object_policies (
  tenant_id    uuid not null references tenants(id),
  object_type  text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  access       text not null check (access in ('none', 'read')),
  updated_at   timestamptz not null default now(),
  updated_by   uuid,
  primary key (tenant_id, object_type)
);

create table ai_field_blocks (
  tenant_id    uuid not null references tenants(id),
  object_type  text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  field        text not null check (field ~ '^[a-z][a-z0-9_]*$'),
  created_at   timestamptz not null default now(),
  created_by   uuid,
  primary key (tenant_id, object_type, field)
);

create table tenant_ai_settings (
  tenant_id      uuid primary key references tenants(id),
  personal_data  boolean not null default false,
  updated_at     timestamptz not null default now(),
  updated_by     uuid
);

create table ai_exclusions (
  tenant_id    uuid not null references tenants(id),
  object_type  text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  record_id    uuid not null,
  created_at   timestamptz not null default now(),
  created_by   uuid,
  primary key (tenant_id, object_type, record_id)
);
create index ai_exclusions_record on ai_exclusions (tenant_id, record_id);

alter table record_types add column ai_excluded boolean not null default false;

-- Read in the tenant (loadActor builds the policy from them); written only through the command layer.
do $$
declare t text;
begin
  foreach t in array array['ai_object_policies', 'ai_field_blocks', 'tenant_ai_settings', 'ai_exclusions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I for select to terr_app using (tenant_id = (select app.tenant_id()))', t || '_read', t);
    execute format($p$create policy %I on %I for all to terr_app
                     using (tenant_id = (select app.tenant_id()) and not (select app.external()))
                     with check (tenant_id = (select app.tenant_id()) and not (select app.external()))$p$, t || '_write', t);
    execute format('grant select, insert, update, delete on %I to terr_app', t);
    execute format('create policy %I on %I to terr_system using (true)', t || '_system', t);
    execute format('grant select, delete on %I to terr_system', t);
  end loop;
end $$;

-- What external callers must not see -----------------------------------------------------------------------------
-- Owner-run so the answer does not depend on what the caller can read; tenant from the context; empty unless
-- the channel is external. Exclusions are few (people set them one by one), so arrays are fine.
create or replace function app.ai_excluded_records(obj text) returns uuid[]
  language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(e.record_id), '{}') from ai_exclusions e
   where app.external() and e.tenant_id = app.tenant_id() and (obj is null or e.object_type = obj)
$$;

create or replace function app.ai_excluded_types() returns uuid[]
  language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(r.id), '{}') from record_types r
   where app.external() and r.tenant_id = app.tenant_id() and r.ai_excluded
$$;

-- Records an activity or task may not be linked to: excluded ones, ones of excluded types, ones of denied objects.
create or replace function app.ai_hidden_activities() returns uuid[]
  language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct l.activity_id), '{}') from activity_links l
   where app.external() and l.tenant_id = app.tenant_id()
     and (   l.object_type = any (app.ai_denied_objects())
          or exists (select 1 from ai_exclusions e where e.tenant_id = l.tenant_id and e.object_type = l.object_type and e.record_id = l.record_id)
          or exists (select 1 from accounts a join record_types rt on rt.tenant_id = a.tenant_id and rt.id = a.record_type_id
                      where l.object_type = 'account' and a.tenant_id = l.tenant_id and a.id = l.record_id and rt.ai_excluded)
          or exists (select 1 from contacts c join record_types rt on rt.tenant_id = c.tenant_id and rt.id = c.record_type_id
                      where l.object_type = 'contact' and c.tenant_id = l.tenant_id and c.id = l.record_id and rt.ai_excluded)
          or exists (select 1 from deals d join record_types rt on rt.tenant_id = d.tenant_id and rt.id = d.record_type_id
                      where l.object_type = 'deal' and d.tenant_id = l.tenant_id and d.id = l.record_id and rt.ai_excluded)
          or exists (select 1 from records r join record_types rt on rt.tenant_id = r.tenant_id and rt.id = r.record_type_id
                      where r.tenant_id = l.tenant_id and r.id = l.record_id and r.object_type = l.object_type and rt.ai_excluded))
$$;

create or replace function app.ai_hidden_tasks() returns uuid[]
  language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(distinct l.task_id), '{}') from task_links l
   where app.external() and l.tenant_id = app.tenant_id()
     and (   l.object_type = any (app.ai_denied_objects())
          or exists (select 1 from ai_exclusions e where e.tenant_id = l.tenant_id and e.object_type = l.object_type and e.record_id = l.record_id)
          or exists (select 1 from accounts a join record_types rt on rt.tenant_id = a.tenant_id and rt.id = a.record_type_id
                      where l.object_type = 'account' and a.tenant_id = l.tenant_id and a.id = l.record_id and rt.ai_excluded)
          or exists (select 1 from contacts c join record_types rt on rt.tenant_id = c.tenant_id and rt.id = c.record_type_id
                      where l.object_type = 'contact' and c.tenant_id = l.tenant_id and c.id = l.record_id and rt.ai_excluded)
          or exists (select 1 from deals d join record_types rt on rt.tenant_id = d.tenant_id and rt.id = d.record_type_id
                      where l.object_type = 'deal' and d.tenant_id = l.tenant_id and d.id = l.record_id and rt.ai_excluded)
          or exists (select 1 from records r join record_types rt on rt.tenant_id = r.tenant_id and rt.id = r.record_type_id
                      where r.tenant_id = l.tenant_id and r.id = l.record_id and r.object_type = l.object_type and rt.ai_excluded))
$$;

do $$
declare f text;
begin
  foreach f in array array['app.ai_excluded_records(text)', 'app.ai_excluded_types()', 'app.ai_hidden_activities()', 'app.ai_hidden_tasks()'] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to terr_app', f);
  end loop;
end $$;

-- Restrictive policies: ANDed with every permissive one, for reads and writes. The channel test comes first and
-- is an InitPlan, so people in the UI pay one constant check per query.
do $$
declare
  t record;
begin
  for t in select * from (values ('accounts', 'account'), ('contacts', 'contact'), ('deals', 'deal'), ('activities', 'activity'), ('tasks', 'task')) v(tbl, obj) loop
    execute format($p$create policy %1$I on %2$I as restrictive for all to terr_app using (
        not (select app.external())
        or (    not (%3$L = any ((select app.ai_denied_objects())::text[]))
            and id <> all ((select app.ai_excluded_records(%3$L))::uuid[])
            and (record_type_id is null or record_type_id <> all ((select app.ai_excluded_types())::uuid[]))%4$s))$p$,
      t.tbl || '_ai_egress', t.tbl, t.obj,
      case t.tbl when 'activities' then E'\n            and id <> all ((select app.ai_hidden_activities())::uuid[])'
                 when 'tasks' then E'\n            and id <> all ((select app.ai_hidden_tasks())::uuid[])' else '' end);
  end loop;
end $$;

-- Custom records: the object comes from the row (ids are unique, so every exclusion of the tenant will do).
create policy records_ai_egress on records as restrictive for all to terr_app using (
  not (select app.external())
  or (    not (object_type = any ((select app.ai_denied_objects())::text[]))
      and id <> all ((select app.ai_excluded_records(null))::uuid[])
      and (record_type_id is null or record_type_id <> all ((select app.ai_excluded_types())::uuid[]))));
