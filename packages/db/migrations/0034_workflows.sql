-- W1. Definitions are append-only. A draft can coexist with a running version.
create table workflows (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  api_name text not null check(api_name ~ '^[a-z][a-z0-9_]{0,62}$'),
  object_type text not null,
  status text not null default 'draft' check(status in ('draft','active','paused','inactive')),
  latest integer not null default 1,
  active integer,
  version integer not null default 1,
  checked_hash text,
  reason text,
  next_at timestamptz,
  created_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  unique (tenant_id,api_name),
  check (status <> 'active' or (active is not null and checked_hash is not null))
);
create index workflows_active on workflows(tenant_id,object_type) where status='active';
create table workflow_versions (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  workflow_id uuid not null,
  number integer not null check(number>0),
  label jsonb not null,
  run_as uuid not null,
  definition jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key(tenant_id,id),
  foreign key (tenant_id,workflow_id) references workflows(tenant_id,id),
  unique(tenant_id,workflow_id,number)
);
-- The run-as id must survive membership revocation. Every live step reloads that membership.
alter table workflows add constraint live_workflow foreign key (tenant_id,id,active)
  references workflow_versions(tenant_id,workflow_id,number);
create table workflow_runs (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  workflow_id uuid not null,
  number integer not null,
  run_as uuid not null,
  record_id uuid not null,
  record_version integer not null,
  source_key text not null,
  path jsonb not null default '[]',
  prior jsonb not null default '{}',
  status text not null default 'queued' check(status in ('queued','waiting','done','skipped','failed','cancelled','blocked')),
  step integer not null default 0,
  attempts integer not null default 0,
  results jsonb not null default '[]',
  error text,
  due_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(tenant_id,id),
  foreign key (tenant_id,workflow_id,number) references workflow_versions(tenant_id,workflow_id,number),
  unique(tenant_id,workflow_id,source_key)
);
create index workflow_queue on workflow_runs(due_at,id) where status in ('queued','waiting');
create index workflow_recent on workflow_runs(tenant_id,created_at desc);
alter table workflows enable row level security;
alter table workflows force row level security;
alter table workflow_versions enable row level security;
alter table workflow_versions force row level security;
alter table workflow_runs enable row level security;
alter table workflow_runs force row level security;

create function app.w_admin() returns boolean language sql stable as $$
 select app.actor_type()='user' and app.perm_rank('*','admin')=3
   and nullif(current_setting('app.limit',true),'') is null
$$;
create function app.w_id() returns uuid language sql stable as $$
 select nullif(current_setting('app.workflow_id',true),'')::uuid
$$;
create function app.w_run() returns uuid language sql stable as $$
 select nullif(current_setting('app.workflow_run_id',true),'')::uuid
$$;
create policy wf_admin on workflows to terr_app using (tenant_id=app.tenant_id() and app.w_admin())
  with check (tenant_id=app.tenant_id() and app.w_admin());
create policy wv_admin on workflow_versions to terr_app using (tenant_id=app.tenant_id() and app.w_admin())
  with check (tenant_id=app.tenant_id() and app.w_admin() and created_by=app.user_id());
create policy wr_admin on workflow_runs to terr_app using (tenant_id=app.tenant_id() and app.w_admin())
  with check (tenant_id=app.tenant_id() and app.w_admin());
create policy wf_work on workflows for select to terr_app using (tenant_id=app.tenant_id() and id=app.w_id());
create policy wv_work on workflow_versions for select to terr_app using (tenant_id=app.tenant_id() and workflow_id=app.w_id() and run_as=app.user_id());
create policy wr_work on workflow_runs for select to terr_app using
  (tenant_id=app.tenant_id() and workflow_id=app.w_id() and id=app.w_run() and run_as=app.user_id());
create policy wr_progress on workflow_runs for update to terr_app using
  (tenant_id=app.tenant_id() and workflow_id=app.w_id() and id=app.w_run() and run_as=app.user_id())
  with check (tenant_id=app.tenant_id() and workflow_id=app.w_id() and id=app.w_run() and run_as=app.user_id());
grant select,insert,update(status,active,latest,version,checked_hash,reason,next_at,updated_at) on workflows to terr_app;
grant select,insert on workflow_versions to terr_app;
grant select,insert,update(status,step,record_version,results,error,attempts,due_at,updated_at) on workflow_runs to terr_app;
create policy wf_capture on workflows to terr_owner using (tenant_id=app.tenant_id()) with check(tenant_id=app.tenant_id());
create policy wv_capture on workflow_versions for select to terr_owner using (tenant_id=app.tenant_id());
create policy wr_capture on workflow_runs to terr_owner using (tenant_id=app.tenant_id()) with check (tenant_id=app.tenant_id());
-- Worker discovery is limited to dispatch metadata (no definitions, previous values or credentials).
create policy wr_claim on workflow_runs for select to terr_system using (status in ('queued','waiting'));
grant select(tenant_id,id,workflow_id,number,run_as,due_at,status) on workflow_runs to terr_system;
create policy wf_clock on workflows for select to terr_system using (status='active');
grant select(tenant_id,id,active,status,next_at) on workflows to terr_system;

alter table audit_log add column workflow_id uuid, add column workflow_version integer, add column workflow_run_id uuid,
  add column integration_id uuid, add column integration_run_id uuid;

-- One comparison for current and previous values. The queue retains only match bits, never the old record.
create function app.workflow_match(actual text, op text, expected text) returns boolean language plpgsql stable as $$
declare a text:=app.search_text(actual); b text:=app.search_text(trim(expected)); cmp integer;
begin
  if op='empty' then return coalesce(actual,'')=''; end if;
  if op='filled' then return coalesce(actual,'')<>''; end if;
  if actual is null then return false; end if;
  if op='contains' then return strpos(a,b)>0; end if;
  if op='starts' then return strpos(a,b)=1; end if;
  if a ~ '^-?[0-9]{1,40}([.][0-9]{1,30})?$' and b ~ '^-?[0-9]{1,40}([.][0-9]{1,30})?$' then
    cmp:=sign(a::numeric-b::numeric);
  else
    cmp:=case when a=b then 0 when a<b then -1 else 1 end;
  end if;
  return case op when 'eq' then cmp=0 when 'neq' then cmp<>0 when 'lt' then cmp<0 when 'lte' then cmp<=0
    when 'gt' then cmp>0 when 'gte' then cmp>=0 else false end;
end $$;

-- Keep only changed keys and previous-condition booleans in transaction-local state.
-- The outbox insert below, never the table write by itself, enqueues the work.
create function app.w_capture() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare obj text:=tg_argv[0]; a jsonb; b jsonb; diff jsonb:='[]'; tests jsonb:='{}'; f record;
begin
  if obj='record' then obj:=new.object_type; end if;
  if new.tenant_id is distinct from app.tenant_id() or new.deleted_at is not null or
     not exists(select 1 from workflows where tenant_id=new.tenant_id and status='active' and object_type=obj)
     then return new; end if;
  if tg_op='UPDATE' then
    a:=(old.custom||to_jsonb(old)) - array['custom','search','version','updated_at','updated_by','embedding'];
    b:=(new.custom||to_jsonb(new)) - array['custom','search','version','updated_at','updated_by','embedding'];
    select coalesce(jsonb_agg(k),'[]') into diff from jsonb_object_keys(a||b) k where a->k is distinct from b->k;
    for f in select w.id, e.ord, e.r from workflows w
      join workflow_versions v on (v.tenant_id,v.workflow_id,v.number)=(w.tenant_id,w.id,w.active)
      cross join lateral jsonb_array_elements(v.definition->'filters') with ordinality e(r,ord)
      where w.tenant_id=new.tenant_id and w.status='active' and w.object_type=obj and e.r->>'previous'='true'
    loop
      tests:=tests||jsonb_build_object(f.id::text||':'||(f.ord-1),app.workflow_match(a->>(f.r->>'field'),f.r->>'op',f.r->>'value'));
    end loop;
  end if;
  perform set_config('app.workflow_change',jsonb_build_object('id',new.id,'obj',obj,'n',new.version,'op',tg_op,'keys',diff,'tests',tests)::text,true);
  return new;
end $$;
revoke all on function app.w_capture() from public;
create trigger wf_account after insert or update of version on accounts for each row execute function app.w_capture('account');
create trigger wf_contact after insert or update of version on contacts for each row execute function app.w_capture('contact');
create trigger wf_deal after insert or update of version on deals for each row execute function app.w_capture('deal');
create trigger wf_record after insert or update of version on records for each row execute function app.w_capture('record');
create trigger wf_task after insert or update of version on tasks for each row execute function app.w_capture('task');
create trigger wf_activity after insert or update of version on activities for each row execute function app.w_capture('activity');

create function app.w_dispatch() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare change jsonb:=nullif(current_setting('app.workflow_change',true),'')::jsonb;
  path jsonb:=coalesce(nullif(current_setting('app.workflow_path',true),'')::jsonb,'[]');
  item record; key text; blocked text; matches jsonb;
begin
  if change is null or new.tenant_id is distinct from app.tenant_id()
     or new.payload->>'id' is distinct from change->>'id'
     or split_part(new.type,'.',1)<>change->>'obj' then return new; end if;
  perform set_config('app.workflow_change','',true);
  if split_part(new.type,'.',2) not in ('create','update','stage_changed') then return new; end if;
  for item in select w.id,w.active,v.run_as,v.definition->'trigger' as trig
    from workflows w join workflow_versions v on (v.tenant_id,v.workflow_id,v.number)=(w.tenant_id,w.id,w.active)
    where w.tenant_id=new.tenant_id and w.object_type=change->>'obj' and w.status='active'
  loop
    if not coalesce(case item.trig->>'type'
      when 'record_created' then change->>'op'='INSERT'
      when 'record_updated' then change->>'op'='UPDATE' and jsonb_array_length(change->'keys')>0
      when 'field_changed' then (change->'keys') ?| array(select jsonb_array_elements_text(item.trig->'fields'))
      when 'stage_changed' then (change->'keys') ? 'stage_id'
      else false end,false) then continue; end if;
    key:=item.id::text||':'||(change->>'id');
    blocked:=case when path ? key then 'loop' when jsonb_array_length(path)>=4 then 'depth_limit' end;
    if (select count(*) from workflow_runs where tenant_id=new.tenant_id and created_at>=now()-interval '1 hour')>=1000 then
      update workflows set status='paused',reason='hourly_limit',version=version+1,updated_at=now()
        where tenant_id=new.tenant_id and id=item.id and status='active';
      continue;
    end if;
    select coalesce(jsonb_object_agg(split_part(k,':',2),val),'{}') into matches
      from jsonb_each(change->'tests') e(k,val) where split_part(k,':',1)=item.id::text;
    insert into workflow_runs (tenant_id,id,workflow_id,number,run_as,record_id,record_version,source_key,path,prior,status,error)
      values(new.tenant_id,uuidv7(),item.id,item.active,item.run_as,(change->>'id')::uuid,(change->>'n')::integer,
        'event:'||new.id,path||jsonb_build_array(key),matches,case when blocked is null then 'queued' else 'blocked' end,blocked)
      on conflict do nothing;
  end loop;
  return new;
end $$;
revoke all on function app.w_dispatch() from public;
create trigger workflow_event after insert on outbox for each row execute function app.w_dispatch();

-- Narrow worker operation for revoked members, failed checks and drift. No activation privilege.
create function app.w_pause(reason_code text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if reason_code not in ('access_lost','mapping_out_of_date','hourly_limit') then raise exception 'invalid pause reason'; end if;
  update workflows w set status='paused',reason=reason_code,updated_at=now(),version=version+1
    where w.tenant_id=app.tenant_id() and w.id=app.w_id() and w.status='active' and exists(
      select 1 from workflow_runs r where (r.tenant_id,r.workflow_id,r.number)=(w.tenant_id,w.id,w.active)
       and r.id=app.w_run() and r.run_as=app.user_id());
end $$;
revoke all on function app.w_pause(text) from public;
grant execute on function app.w_pause(text) to terr_app;

-- SELECT FOR SHARE also consults UPDATE policies. Permit the lock, never an update through this policy.
create policy wf_lock on workflows for update to terr_app using (tenant_id=app.tenant_id() and id=app.w_id()) with check (false);
