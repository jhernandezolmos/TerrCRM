-- Terr Pages (D6, D8). A draft never changes the rendered version. Source and
-- client data live outside audit/outbox payloads. Version numbers are per item.
create table pages (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  kind text not null check (kind in ('page','widget','action')),
  slug text not null check (length(slug) between 1 and 80 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  owner_id uuid not null,
  team_id uuid,
  status text not null default 'draft' check (status in ('draft','published','disabled')),
  version integer not null default 1 check (version>0),
  latest integer not null default 1 check (latest>0),
  live integer,
  released integer[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  deleted_at timestamptz,
  primary key (tenant_id,id),
  foreign key (tenant_id,team_id) references teams(tenant_id,id),
  check (status<>'published' or live is not null),
  check (live is null or live=any(released))
);
create unique index pages_path on pages(tenant_id,slug) where deleted_at is null;
create index pages_owner on pages(tenant_id,owner_id);
create index pages_team on pages(tenant_id,team_id);

create table page_versions (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  page_id uuid not null,
  number integer not null check(number>0),
  title text not null check(length(title) between 1 and 120),
  html text not null,
  manifest jsonb not null check(jsonb_typeof(manifest)='object'),
  sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),
  size_bytes integer not null check(size_bytes=octet_length(html) and size_bytes between 1 and 524288),
  summary text not null check(length(summary) between 1 and 200),
  created_by uuid not null,
  client_id text,
  agent_id text,
  created_at timestamptz not null default now(),
  primary key (tenant_id,id),
  unique (tenant_id,page_id,number),
  foreign key (tenant_id,page_id) references pages(tenant_id,id) on delete cascade
);
alter table pages add constraint page_live_source foreign key (tenant_id,id,live)
  references page_versions(tenant_id,page_id,number) deferrable initially deferred;

create table page_placements (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  page_id uuid not null,
  object_type text,
  slot text not null check(slot in ('home','record.sidebar','record.header','list.toolbar')),
  record_type_id uuid,
  position integer not null default 0,
  placed_by uuid not null,
  placed_at timestamptz not null default now(),
  primary key (tenant_id,id),
  foreign key (tenant_id,page_id) references pages(tenant_id,id) on delete cascade,
  foreign key (tenant_id,object_type,record_type_id) references record_types(tenant_id,object_type,id) on delete cascade,
  unique nulls not distinct (tenant_id,page_id,object_type,slot,record_type_id),
  check ((slot='home')=(object_type is null)),
  check (record_type_id is null or slot in ('record.sidebar','record.header'))
);
create index page_slot on page_placements(tenant_id,slot,object_type,position);

create table page_data (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  page_id uuid not null,
  scope text not null check(scope in ('page','user','record')),
  user_id uuid,
  object_type text,
  record_id uuid,
  key text not null check(key ~ '^[a-zA-Z0-9_.-]{1,100}$'),
  value jsonb not null check(octet_length(value::text)<=65536),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  account_ref uuid generated always as (case when object_type='account' then record_id end) stored,
  contact_ref uuid generated always as (case when object_type='contact' then record_id end) stored,
  deal_ref uuid generated always as (case when object_type='deal' then record_id end) stored,
  custom_ref uuid generated always as (case when object_type not in ('account','contact','deal') then record_id end) stored,
  primary key (tenant_id,id),
  unique nulls not distinct(tenant_id,page_id,scope,user_id,object_type,record_id,key),
  foreign key (tenant_id,page_id) references pages(tenant_id,id) on delete cascade,
  foreign key (tenant_id,account_ref) references accounts(tenant_id,id) on delete cascade,
  foreign key (tenant_id,contact_ref) references contacts(tenant_id,id) on delete cascade,
  foreign key (tenant_id,deal_ref) references deals(tenant_id,id) on delete cascade,
  foreign key (tenant_id,custom_ref) references records(tenant_id,id) on delete cascade,
  check((scope='user')=(user_id is not null)),
  check((scope='record')=(object_type is not null) and (scope='record')=(record_id is not null))
);
create index page_data_user on page_data(tenant_id,user_id);
create index page_data_record on page_data(tenant_id,object_type,record_id);

alter table pages enable row level security;
alter table pages force row level security;
alter table page_versions enable row level security;
alter table page_versions force row level security;
alter table page_placements enable row level security;
alter table page_placements force row level security;
alter table page_data enable row level security;
alter table page_data force row level security;

-- A private Page needs a deliberate share, even for a role with broad CRM read access.
-- Only the owner or a page administrator can see unpublished source.
create function app.page_manager(owner uuid) returns boolean language sql stable as $$
  select owner=app.user_id() or (app.actor_type()='user' and app.perm_rank('page','admin')=3)
$$;
create function app.page_can(owner uuid,act text) returns boolean language sql stable as $$
  select app.actor_type()='user' and (app.perm_rank('page',act)=3 or
    (app.perm_rank('page',act)>0 and owner=app.user_id()))
$$;
create policy pages_read on pages for select to terr_app using (
  tenant_id=app.tenant_id() and app.perm_rank('page','read')>0 and
  (app.page_manager(owner_id) or (status='published' and deleted_at is null and app.has_share('page',id,'read')))
);
create policy pages_insert on pages for insert to terr_app with check (
  tenant_id=app.tenant_id() and (app.user_id()=owner_id or
    (app.actor_type()='user' and app.perm_rank('page','admin')=3
      and exists(select 1 from memberships where user_id=owner_id))) and app.can_create('page',owner_id,team_id)
  and status='draft' and live is null and released='{}' and latest=1 and deleted_at is null
);
create policy pages_edit on pages for update to terr_app using (
  tenant_id=app.tenant_id() and deleted_at is null and app.page_manager(owner_id)
  and (app.can_edit('page',id,owner_id,team_id) or app.page_can(owner_id,'approve') or app.page_can(owner_id,'delete'))
) with check (tenant_id=app.tenant_id() and app.page_manager(owner_id));
grant select,insert,update(version,latest,live,released,status,deleted_at,updated_at,updated_by) on pages to terr_app;

create function app.page_guard() returns trigger language plpgsql as $$
begin
  if (new.live,new.released,new.status) is distinct from (old.live,old.released,old.status)
     and app.page_can(old.owner_id,'approve') is not true then
    raise exception 'page approval required' using errcode='42501';
  end if;
  if new.deleted_at is distinct from old.deleted_at and app.page_can(old.owner_id,'delete') is not true then
    raise exception 'page deletion denied' using errcode='42501';
  end if;
  if new.latest<>old.latest and app.can_edit('page',old.id,old.owner_id,old.team_id) is not true then
    raise exception 'page edit denied' using errcode='42501';
  end if;
  return new;
end $$;
create trigger page_changes before update on pages for each row execute function app.page_guard();

create policy page_versions_read on page_versions for select to terr_app using (
  tenant_id=app.tenant_id() and exists(select 1 from pages p where p.id=page_id and p.deleted_at is null
    and (app.page_manager(p.owner_id) or (p.status='published' and p.live=number)))
);
create policy page_versions_insert on page_versions for insert to terr_app with check (
  tenant_id=app.tenant_id() and created_by=app.user_id() and exists(
    select 1 from pages p where p.id=page_id and p.deleted_at is null and p.latest=number
    and app.page_manager(p.owner_id) and (case when number=1 then app.can_create('page',p.owner_id,p.team_id)
      else app.can_edit('page',p.id,p.owner_id,p.team_id) end))
);
-- Immutable source. Prune only old, non-live versions when appending beyond retention.
create policy page_versions_prune on page_versions for delete to terr_app using (
  tenant_id=app.tenant_id() and exists(select 1 from pages p where p.id=page_id and app.page_manager(p.owner_id)
    and app.can_edit('page',p.id,p.owner_id,p.team_id) and number<=p.latest-49 and number is distinct from p.live)
);
grant select,insert,delete on page_versions to terr_app;
create policy page_placements_read on page_placements for select to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and exists(
    select 1 from pages p where p.id=page_id and p.deleted_at is null and (p.status='published' or app.page_manager(p.owner_id)))
);
create policy page_placements_insert on page_placements for insert to terr_app with check (
  tenant_id=app.tenant_id() and placed_by=app.user_id() and exists(
    select 1 from pages p join page_versions v on v.page_id=p.id and v.number=p.live
    where p.id=page_placements.page_id and p.status='published' and p.deleted_at is null and app.page_can(p.owner_id,'approve')
      and (v.manifest->'slots') ? slot and (slot='home' or (v.manifest->'objects') ? object_type))
);
create policy page_placements_delete on page_placements for delete to terr_app using (
  tenant_id=app.tenant_id() and exists(select 1 from pages p where p.id=page_id and app.page_can(p.owner_id,'approve'))
);
grant select,insert,delete on page_placements to terr_app;

-- Storage is available only in the live version. Changes of version or access
-- take effect at the next call. Record scope always rechecks the parent row.
create function app.page_data_allowed(pid uuid,mode text,viewer uuid,obj text,rid uuid,writing boolean)
returns boolean language sql stable as $$
  select app.actor_type()='user' and exists (
    select 1 from pages p join page_versions v on v.page_id=p.id and v.number=p.live
     where p.id=pid and p.deleted_at is null and p.status='published'
       and v.manifest->'storage'->mode='true'::jsonb
       and case mode
         when 'page' then true
         when 'user' then viewer=app.user_id()
         when 'record' then (v.manifest->'objects') ? obj and
           (case when writing then app.record_editable(obj,rid) else app.record_visible(obj,rid) end)
         else false end)
$$;
create policy page_data_read on page_data for select to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and (
    app.page_data_allowed(page_id,scope,user_id,object_type,record_id,false)
    or (scope='user' and user_id=app.user_id())
    or (scope='page' and app.perm_rank('page','admin')=3)
    or (scope='record' and app.perm_rank(object_type,'export')=3 and app.record_visible(object_type,record_id)))
);
create policy page_data_insert on page_data for insert to terr_app with check (
  tenant_id=app.tenant_id() and updated_by=app.user_id()
  and app.page_data_allowed(page_id,scope,user_id,object_type,record_id,true)
);
create policy page_data_update on page_data for update to terr_app using (
  tenant_id=app.tenant_id() and app.page_data_allowed(page_id,scope,user_id,object_type,record_id,true)
) with check (tenant_id=app.tenant_id() and updated_by=app.user_id()
  and app.page_data_allowed(page_id,scope,user_id,object_type,record_id,true));
create policy page_data_remove on page_data for delete to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and (
    (scope='user' and user_id=app.user_id()) or (scope='page' and app.perm_rank('page','admin')=3)
    or app.page_data_allowed(page_id,scope,user_id,object_type,record_id,true))
);
grant select,insert,delete,update(value,version,updated_at,updated_by) on page_data to terr_app;

-- Quotas include other people's private rows. The definer sees those only
-- inside a trigger, constrained to this tenant, and returns no row data.
create policy page_count on pages for select to terr_owner using (tenant_id=app.tenant_id());
create policy page_data_count on page_data for select to terr_owner using (tenant_id=app.tenant_id());
create policy page_limit_read on tenant_limits for select to terr_owner using (tenant_id=app.tenant_id());
create function app.page_quota() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare used bigint; cap bigint;
begin
  if tg_table_name='pages' then
    perform pg_advisory_xact_lock(hashtextextended('pages:'||new.tenant_id,0));
    select coalesce((select value from tenant_limits where name='pages' and tenant_id=new.tenant_id),200) into cap;
    select count(*) into used from pages where tenant_id=new.tenant_id and deleted_at is null;
  else
    perform pg_advisory_xact_lock(hashtextextended('page-data:'||new.page_id,0));
    cap:=5242880;
    select coalesce(sum(octet_length(value::text)+octet_length(key)),0) into used from page_data
      where tenant_id=new.tenant_id and page_id=new.page_id;
  end if;
  if used>cap then raise exception 'page quota reached' using errcode='23514'; end if;
  return null;
end $$;
revoke all on function app.page_quota() from public;
create trigger page_count_check after insert on pages for each row execute function app.page_quota();
create trigger page_data_check after insert or update on page_data for each row execute function app.page_quota();

-- Avoid extending record_table. Pages must never become contact links,
-- attachment parents or arbitrary custom records.
create function app.page_can_grant(rid uuid) returns boolean language sql stable as $$
  select exists (select 1 from pages where id=rid and deleted_at is null
    and app.page_manager(owner_id) and app.page_can(owner_id,'share'))
$$;
create policy page_grant on record_shares for insert to terr_app with check (
  tenant_id=app.tenant_id() and object_type='page' and access='read' and granted_by=app.user_id()
  and app.page_can_grant(record_id)
);
create policy page_revoke on record_shares for delete to terr_app using (
  tenant_id=app.tenant_id() and object_type='page' and app.page_can_grant(record_id)
);
