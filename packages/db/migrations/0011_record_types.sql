-- 0011 record types (D5, docs/security-model.md §2.6): per object, a type narrows picklist values and adds required
-- fields; deals' types may fix the pipeline. Assignments say which roles/sets may use a type and each one's default.
-- The command layer validates every write against the record's type (all writers get the same rules).

create table record_types (
  tenant_id        uuid not null references tenants(id),
  id               uuid not null,
  object_type      text not null check (object_type in ('account', 'contact', 'deal', 'activity', 'task')),
  api_name         text not null check (api_name ~ '^[a-z][a-z0-9_]*$'),
  label            jsonb not null check (jsonb_typeof(label) = 'object'),
  description      text,
  active           boolean not null default true,
  pipeline_id      uuid,
  picklist_values  jsonb not null default '{}' check (jsonb_typeof(picklist_values) = 'object'),  -- field -> [allowed values]
  required_fields  text[] not null default '{}' check (array_position(required_fields, null) is null),
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, object_type, api_name),
  unique (tenant_id, object_type, id),
  foreign key (tenant_id, pipeline_id) references pipelines (tenant_id, id),
  check (pipeline_id is null or object_type = 'deal')
);

create table record_type_assignments (
  tenant_id          uuid not null references tenants(id),
  record_type_id     uuid not null,
  permission_set_id  uuid not null,
  object_type        text not null,
  is_default         boolean not null default false,
  created_at         timestamptz not null default now(),
  primary key (tenant_id, record_type_id, permission_set_id),
  foreign key (tenant_id, object_type, record_type_id) references record_types (tenant_id, object_type, id),
  foreign key (tenant_id, permission_set_id) references permission_sets (tenant_id, id) on delete cascade
);
-- One default type per role/set and object.
create unique index record_type_assignments_one_default on record_type_assignments (tenant_id, permission_set_id, object_type) where is_default;

alter table accounts add column record_type_id uuid, add foreign key (tenant_id, record_type_id) references record_types (tenant_id, id);
alter table contacts add column record_type_id uuid, add foreign key (tenant_id, record_type_id) references record_types (tenant_id, id);
alter table deals add column record_type_id uuid, add foreign key (tenant_id, record_type_id) references record_types (tenant_id, id);
alter table activities add column record_type_id uuid, add foreign key (tenant_id, record_type_id) references record_types (tenant_id, id);
alter table tasks add column record_type_id uuid, add foreign key (tenant_id, record_type_id) references record_types (tenant_id, id);

-- A record's type must belong to its object (the composite FK above cannot say which object a table is).
create or replace function app.record_type_matches() returns trigger language plpgsql as $$
begin
  if new.record_type_id is not null and not exists (
       select 1 from record_types where tenant_id = new.tenant_id and id = new.record_type_id and object_type = tg_argv[0]) then
    raise exception 'record type belongs to another object' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger accounts_record_type before insert or update of record_type_id on accounts for each row execute function app.record_type_matches('account');
create trigger contacts_record_type before insert or update of record_type_id on contacts for each row execute function app.record_type_matches('contact');
create trigger deals_record_type before insert or update of record_type_id on deals for each row execute function app.record_type_matches('deal');
create trigger activities_record_type before insert or update of record_type_id on activities for each row execute function app.record_type_matches('activity');
create trigger tasks_record_type before insert or update of record_type_id on tasks for each row execute function app.record_type_matches('task');

-- Configuration: every member reads it (forms), only schema:admin changes it.
alter table record_types enable row level security;
alter table record_types force row level security;
create policy record_types_read on record_types for select to terr_app using (tenant_id = app.tenant_id());
create policy record_types_admin on record_types for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3);
grant select, insert, update on record_types to terr_app;

alter table record_type_assignments enable row level security;
alter table record_type_assignments force row level security;
create policy record_type_assignments_read on record_type_assignments for select to terr_app using (tenant_id = app.tenant_id());
create policy record_type_assignments_admin on record_type_assignments for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.perm_rank('schema', 'admin') = 3);
grant select, insert, update, delete on record_type_assignments to terr_app;
