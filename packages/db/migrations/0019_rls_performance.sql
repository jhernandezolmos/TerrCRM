-- 0019 RLS read policies that scale (B11, D29). Same rules as app.can_read (0006) and the activity/task link
-- visibility (0009), written so Postgres evaluates the caller's context once per query instead of once per row:
--   * every app.* call on constants is wrapped in a scalar sub-select, so it becomes an InitPlan (computed once);
--   * manual shares are one uncorrelated `id in (select record_id ...)` (a hashed SubPlan, built once, and only when
--     no earlier branch already granted the row);
--   * app.record_visible (link visibility) uses static primary-key lookups for the standard objects.
-- Measured at the domain-model.md §11 design targets with packages/domain/bench/volume.ts (docs/spikes.md).
-- Write policies are unchanged: they touch one row at a time.

do $$
declare
  t record;
  reach text;
begin
  for t in select * from (values ('accounts', 'account'), ('contacts', 'contact'), ('deals', 'deal')) v(tbl, obj) loop
    reach := format($f$
      tenant_id = (select app.tenant_id())
      and (select app.perm_rank(%1$L, 'read')) > 0
      and (    (select app.perm_rank(%1$L, 'read')) = 3
            or owner_id = (select app.user_id())
            or (select app.sharing_default(%1$L)) in ('tenant_read', 'tenant_read_write')
            or (((select app.perm_rank(%1$L, 'read')) = 2 or (select app.sharing_default(%1$L)) = 'team_read')
                and team_id = any ((select app.team_ids())::uuid[]))
            or id in (select s.record_id from record_shares s
                       where s.tenant_id = (select app.tenant_id()) and s.object_type = %1$L
                         and (s.expires_at is null or s.expires_at > now())
                         and ((s.grantee_type = 'user' and s.grantee_id = (select app.user_id()))
                           or (s.grantee_type = 'team' and s.grantee_id = any ((select app.team_ids())::uuid[])))))$f$, t.obj);
    execute format('drop policy %I on %I', t.obj || 's_read', t.tbl);
    execute format('create policy %I on %I for select to terr_app using (%s)', t.obj || 's_read', t.tbl, reach);
  end loop;
end $$;

-- A link is visible when its record is (0009, 0012). The link policies keep calling app.record_visible (a policy
-- with sub-selects there would make activities <-> activity_links recursive); the function now looks up the standard
-- objects with static queries (plans cached per session, primary key, the table's own RLS) instead of dynamic SQL.
create or replace function app.record_visible(obj text, rid uuid) returns boolean
  language plpgsql stable as $$
declare
  tbl text;
  ok boolean;
begin
  case obj
    when 'account' then return exists (select 1 from accounts where tenant_id = app.tenant_id() and id = rid and deleted_at is null);
    when 'contact' then return exists (select 1 from contacts where tenant_id = app.tenant_id() and id = rid and deleted_at is null);
    when 'deal' then return exists (select 1 from deals where tenant_id = app.tenant_id() and id = rid and deleted_at is null);
    else null;
  end case;
  tbl := app.record_table(obj);
  if tbl is null then
    return false;
  end if;
  execute format('select exists (select 1 from %I where tenant_id = app.tenant_id() and id = $1 and deleted_at is null%s)', tbl, app.object_filter(obj))
    into ok using rid;
  return ok;
end
$$;

-- Activities and tasks: their own reach (as above), or any visible link (and for tasks, the assignee).
drop policy activities_read on activities;
create policy activities_read on activities for select to terr_app using (
  tenant_id = (select app.tenant_id())
  and (select app.perm_rank('activity', 'read')) > 0
  and (    (select app.perm_rank('activity', 'read')) = 3
        or owner_id = (select app.user_id())
        or (select app.sharing_default('activity')) in ('tenant_read', 'tenant_read_write')
        or (((select app.perm_rank('activity', 'read')) = 2 or (select app.sharing_default('activity')) = 'team_read')
            and team_id = any ((select app.team_ids())::uuid[]))
        or exists (select 1 from activity_links l where l.tenant_id = activities.tenant_id and l.activity_id = activities.id)
        or id in (select s.record_id from record_shares s
                   where s.tenant_id = (select app.tenant_id()) and s.object_type = 'activity'
                     and (s.expires_at is null or s.expires_at > now())
                     and ((s.grantee_type = 'user' and s.grantee_id = (select app.user_id()))
                       or (s.grantee_type = 'team' and s.grantee_id = any ((select app.team_ids())::uuid[]))))));

drop policy tasks_read on tasks;
create policy tasks_read on tasks for select to terr_app using (
  tenant_id = (select app.tenant_id())
  and (select app.perm_rank('task', 'read')) > 0
  and (    (select app.perm_rank('task', 'read')) = 3
        or owner_id = (select app.user_id())
        or assignee_id = (select app.user_id())
        or (select app.sharing_default('task')) in ('tenant_read', 'tenant_read_write')
        or (((select app.perm_rank('task', 'read')) = 2 or (select app.sharing_default('task')) = 'team_read')
            and team_id = any ((select app.team_ids())::uuid[]))
        or exists (select 1 from task_links l where l.tenant_id = tasks.tenant_id and l.task_id = tasks.id)
        or id in (select s.record_id from record_shares s
                   where s.tenant_id = (select app.tenant_id()) and s.object_type = 'task'
                     and (s.expires_at is null or s.expires_at > now())
                     and ((s.grantee_type = 'user' and s.grantee_id = (select app.user_id()))
                       or (s.grantee_type = 'team' and s.grantee_id = any ((select app.team_ids())::uuid[]))))));

create index record_shares_object_grantee on record_shares (tenant_id, object_type, grantee_id);

-- Full-text search under forced RLS (D29): `@@` is not leakproof, so Postgres checks every row's access before the
-- match and never uses the GIN index (77 s for an activity search over 1M rows). This owner-run function finds the
-- newest matching ids with the index, inside the caller's tenant only; the command then reads those ids under the
-- caller's RLS and field rules. It returns ids, never content, and only to the command layer.
create function app.search_candidates(tbl text, q tsquery, obj text, cap integer) returns setof uuid
  language plpgsql stable security definer set search_path = pg_catalog, public as $$
begin
  if tbl not in ('accounts', 'contacts', 'deals', 'activities', 'records') then
    raise exception 'not a searchable table: %', tbl using errcode = '22023';
  end if;
  if app.tenant_id() is null then
    return;
  end if;
  return query execute format(
    -- Materialized: always the GIN index (a backward primary-key scan with a filter took 3.4 s for a rare word).
    'with m as materialized (select id from %I where tenant_id = app.tenant_id() and deleted_at is null and search @@ $1%s)
     select id from m order by id desc limit $2',
    tbl, case when tbl = 'records' then ' and object_type = $3' else '' end)
    using q, least(greatest(cap, 1), 10000), obj;
end $$;
revoke all on function app.search_candidates(text, tsquery, text, integer) from public;
grant execute on function app.search_candidates(text, tsquery, text, integer) to terr_app;
