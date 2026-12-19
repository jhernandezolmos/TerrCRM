-- W4. Only encrypted envelopes cross the network boundary into durable storage.
-- Both controls and claims are tenant-scoped. Workers discover ids, not configurations.
create table integrations (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  api_name text not null check(api_name ~ '^[a-z][a-z0-9_]{0,62}$'),
  label jsonb not null,
  object_type text not null,
  run_as uuid,
  settings jsonb not null,
  mapping jsonb not null,
  endpoint_enc text,
  cursor_enc text,
  checked jsonb,
  last_sample jsonb,
  version integer not null default 1,
  status text not null default 'draft' check(status in ('draft','checked','active','paused')),
  reason text,
  next_at timestamptz,
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  unique (tenant_id,api_name),
  check (status<>'active' or (checked is not null and run_as is not null))
);
create index integration_clock on integrations(next_at,id) where status='active' and next_at is not null;
create table integration_runs (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  integration_id uuid not null,
  version integer not null,
  run_as uuid not null,
  mode text not null check(mode in ('sample','pull','upload','push')),
  status text not null default 'queued' check(status in ('queued','retrying','done','failed','cancelled')),
  attempts integer not null default 0,
  due_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_error text,
  rows_total integer,
  next_row integer not null default 0,
  report jsonb not null default '[]',
  extra integer not null default 0,
  payload_enc text,
  primary key(tenant_id,id),
  foreign key (tenant_id,integration_id) references integrations(tenant_id,id),
  check (rows_total is null or next_row between 0 and rows_total)
);
create unique index integration_busy on integration_runs(tenant_id,integration_id) where status in ('queued','retrying');
create index integration_due on integration_runs(due_at,id) where status in ('queued','retrying');
create index integration_history on integration_runs(tenant_id,integration_id,created_at desc);

create function app.i_id() returns uuid language sql stable as $$
  select nullif(current_setting('app.integration_id',true),'')::uuid
$$;
create function app.i_run() returns uuid language sql stable as $$
  select nullif(current_setting('app.integration_run_id',true),'')::uuid
$$;

alter table integrations enable row level security;
alter table integrations force row level security;
alter table integration_runs enable row level security;
alter table integration_runs force row level security;
create policy integration_admin on integrations to terr_app
  using(tenant_id=app.tenant_id() and app.w_admin() and app.i_id() is null)
  with check(tenant_id=app.tenant_id() and app.w_admin() and app.i_id() is null);
create policy ir_admin on integration_runs to terr_app
  using(tenant_id=app.tenant_id() and app.w_admin() and app.i_id() is null)
  with check(tenant_id=app.tenant_id() and app.w_admin() and app.i_id() is null);
create policy integration_runner on integrations to terr_app
  using(tenant_id=app.tenant_id() and id=app.i_id() and run_as=app.user_id())
  with check(tenant_id=app.tenant_id() and id=app.i_id() and run_as=app.user_id());
create policy ir_runner on integration_runs to terr_app
  using(tenant_id=app.tenant_id() and integration_id=app.i_id() and id=app.i_run() and run_as=app.user_id())
  with check(tenant_id=app.tenant_id() and integration_id=app.i_id() and id=app.i_run() and run_as=app.user_id());
grant select,insert,update(label,run_as,settings,mapping,endpoint_enc,cursor_enc,checked,last_sample,version,status,reason,next_at,updated_at)
  on integrations to terr_app;
grant select,insert,update(status,attempts,due_at,updated_at,last_error,rows_total,next_row,report,extra,payload_enc)
  on integration_runs to terr_app;
create policy integration_due on integrations for select to terr_system using (status='active' and next_at is not null);
grant select(tenant_id,id,run_as,status,next_at) on integrations to terr_system;
create policy ir_due on integration_runs for select to terr_system using (status in ('queued','retrying'));
grant select(tenant_id,id,integration_id,run_as,status,due_at) on integration_runs to terr_system;

-- Keep a source-specific tombstone, including aliases attached to a D22
-- duplicate. A contact deletion removes the link but retains only its digest.
create table inbound_contact_keys (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  key_hash bytea not null check(octet_length(key_hash)=32),
  contact_id uuid,
  primary key(tenant_id,id),
  foreign key (tenant_id,contact_id) references contacts(tenant_id,id) on delete set null (contact_id),
  unique(tenant_id,key_hash)
);
create index inbound_contact_links on inbound_contact_keys (tenant_id,contact_id) where contact_id is not null;
alter table inbound_contact_keys enable row level security;
alter table inbound_contact_keys force row level security;
create policy contact_keys_internal on inbound_contact_keys to terr_owner
  using (tenant_id=app.tenant_id()) with check(tenant_id=app.tenant_id());
create function app.contact_key(source_name text,ext_id text) returns bytea language sql stable strict as $$
  select sha256(convert_to(jsonb_build_array(app.tenant_id(),source_name,ext_id)::text,'UTF8'))
$$;
revoke all on function app.contact_key(text,text) from public;
create function app.suppressed_source(source_name text,ext_id text) returns boolean language sql stable security definer
  set search_path=public,pg_temp as $$
  select exists(select 1 from inbound_contact_keys where tenant_id=app.tenant_id() and contact_id is null
    and key_hash=app.contact_key(source_name,ext_id))
$$;
create function app.link_source(source_name text,ext_id text,cid uuid) returns void language plpgsql security definer
  set search_path=public,pg_temp as $$
begin
  if app.actor_type()<>'user' or not exists(select 1 from contacts where tenant_id=app.tenant_id() and id=cid)
    then raise exception 'unavailable'; end if;
  insert into inbound_contact_keys(tenant_id,id,key_hash,contact_id)
    values (app.tenant_id(),uuidv7(),app.contact_key(source_name,ext_id),cid)
    on conflict(tenant_id,key_hash) do nothing;
  if not exists(select 1 from inbound_contact_keys where tenant_id=app.tenant_id()
      and key_hash=app.contact_key(source_name,ext_id) and contact_id=cid)
    then raise exception 'source key unavailable' using errcode='23505'; end if;
end $$;
revoke all on function app.suppressed_source(text,text),app.link_source(text,text,uuid) from public;
grant execute on function app.suppressed_source(text,text),app.link_source(text,text,uuid) to terr_app;

create function app.forget_source_key() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if old.external_id is not null and old.source is not null and old.tenant_id=app.tenant_id() then
    insert into inbound_contact_keys(tenant_id,id,key_hash,contact_id)
      values(old.tenant_id,uuidv7(),app.contact_key(old.source,old.external_id),null)
      on conflict (tenant_id,key_hash) do update set contact_id=null;
  end if;
  return old;
end $$;
revoke all on function app.forget_source_key() from public;
create trigger forget_source_key before delete on contacts for each row execute function app.forget_source_key();
