-- Only reveal member IDs for due, active versions to the worker.
create policy wv_clock on workflow_versions for select to terr_system using (exists (
  select 1 from workflows w where w.tenant_id=workflow_versions.tenant_id and w.id=workflow_versions.workflow_id
    and w.active=workflow_versions.number and w.status='active' and w.next_at<=now()));
grant select(tenant_id,workflow_id,number,run_as) on workflow_versions to terr_system;

-- The caller finds visible record ids under member RLS. This function can only
-- queue those references against the due version. Each step reads under RLS again.
create function app.w_tick(expected integer, next_time timestamptz, candidates jsonb, problem text)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare w workflows%rowtype; total integer;
begin
  select f.* into w from workflows f join workflow_versions v
    on (v.tenant_id,v.workflow_id,v.number)=(f.tenant_id,f.id,f.active)
    where f.tenant_id=app.tenant_id() and f.id=app.w_id() and f.active=expected and f.status='active'
      and f.next_at<=now() and v.run_as=app.user_id() and v.definition->'trigger'->>'type' in ('scheduled','date_reached')
    for update of f;
  if not found then return 0; end if;
  if problem is not null and problem not in ('mapping_out_of_date','access_lost') then raise exception 'invalid reason'; end if;
  if jsonb_array_length(candidates)>250 then problem:='schedule_limit'; end if;
  perform pg_advisory_xact_lock(hashtextextended('clock:'||w.tenant_id,0));
  if (select count(*) from workflow_runs where tenant_id=w.tenant_id and created_at>=now()-interval '1 hour')
    + jsonb_array_length(candidates)>1000 then problem:='hourly_limit'; end if;
  if problem is not null then
    update workflows set status='paused',version=version+1,reason=problem,next_at=null,updated_at=now()
      where tenant_id=w.tenant_id and id=w.id;
    return 0;
  end if;
  if next_time is null or next_time<=now() then raise exception 'invalid clock'; end if;
  insert into workflow_runs (tenant_id,id,workflow_id,number,run_as,record_id,record_version,source_key,path)
    select w.tenant_id,uuidv7(),w.id,w.active,app.user_id(),r.id,r.version,
      'clock:'||w.active||':'||extract(epoch from w.next_at)||':'||r.id,jsonb_build_array(w.id::text||':'||r.id)
      from jsonb_to_recordset(candidates) as r(id uuid,version integer) on conflict do nothing;
  get diagnostics total=row_count;
  update workflows set next_at=next_time where tenant_id=w.tenant_id and id=w.id;
  return total;
end $$;
revoke all on function app.w_tick(integer,timestamptz,jsonb,text) from public;
grant execute on function app.w_tick(integer,timestamptz,jsonb,text) to terr_app;
