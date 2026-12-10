-- 0023 Connection profiles (C5, D35, rest of D31): each MCP connection (OAuth grant) and personal access token can
-- be narrowed further than its person's rights and the tenant's AI policy:
--   objects       null = every object the AI policy allows; else {"account": "propose", "deal": "read", ...}
--   record_scope  all / team (my teams' records and mine) / own (records I own; tasks also assigned to me)
--   expires_at    when the connection ends (tokens already have one).
-- Only ever narrower: people narrow their own connections; nothing widens one (checked in the command layer).
-- The record scope is enforced in RLS (sharing defaults and manual shares would otherwise reach past it), objects
-- and access in the command layer, the MCP catalogue and the actor's permission limit.

alter table mcp_tokens
  add column objects jsonb check (objects is null or jsonb_typeof(objects) = 'object'),
  add column record_scope text not null default 'all' check (record_scope in ('own', 'team', 'all'));
grant update (objects, record_scope, expires_at) on mcp_tokens to terr_app;

alter table oauth_grants
  add column objects jsonb check (objects is null or jsonb_typeof(objects) = 'object'),
  add column record_scope text not null default 'all' check (record_scope in ('own', 'team', 'all')),
  add column expires_at timestamptz;
grant select (objects, record_scope, expires_at) on oauth_grants to terr_app;
grant update (objects, record_scope, expires_at) on oauth_grants to terr_app;

create or replace function app.ai_scope() returns text
  language sql stable as $$ select coalesce(nullif(current_setting('app.ai_scope', true), ''), 'all') $$;

-- Bearer resolution now returns the connection's narrowing too.
drop function app.resolve_mcp_token(bytea);
create function app.resolve_mcp_token(h bytea)
  returns table (tenant_id uuid, token_id uuid, user_id uuid, profile text, objects jsonb, record_scope text)
  language plpgsql volatile security definer set search_path = pg_catalog, public as $$
begin
  return query
    update mcp_tokens t set last_used_at = now()
      from tenants tn
     where t.token_hash = h and t.revoked_at is null and t.expires_at > now()
       and tn.id = t.tenant_id and tn.mcp_enabled and tn.status = 'active'
     returning t.tenant_id, t.id, t.user_id, t.profile, t.objects, t.record_scope;
end $$;
revoke all on function app.resolve_mcp_token(bytea) from public;
grant execute on function app.resolve_mcp_token(bytea) to terr_app;

drop function app.resolve_oauth_token(bytea);
create function app.resolve_oauth_token(h bytea)
  returns table (tenant_id uuid, grant_id uuid, user_id uuid, client_id text, profile text, objects jsonb, record_scope text)
  language plpgsql volatile security definer set search_path = pg_catalog, public as $$
begin
  return query
    update oauth_grants g set last_used_at = now()
      from oauth_tokens tk, tenants tn
     where tk.token_hash = h and tk.kind = 'access' and tk.expires_at > now()
       and g.tenant_id = tk.tenant_id and g.id = tk.grant_id and g.revoked_at is null
       and (g.expires_at is null or g.expires_at > now())
       and tn.id = g.tenant_id and tn.status = 'active' and tn.mcp_enabled
     returning g.tenant_id, g.id, g.user_id, g.client_id, g.profile, g.objects, g.record_scope;
end $$;
revoke all on function app.resolve_oauth_token(bytea) from public;
grant execute on function app.resolve_oauth_token(bytea) to terr_app;

-- The AI egress policies (0020) gain the record scope.
do $$
declare
  t record;
begin
  for t in select * from (values ('accounts', 'account'), ('contacts', 'contact'), ('deals', 'deal'), ('activities', 'activity'), ('tasks', 'task')) v(tbl, obj) loop
    execute format('drop policy %I on %I', t.tbl || '_ai_egress', t.tbl);
    execute format($p$create policy %1$I on %2$I as restrictive for all to terr_app using (
        not (select app.external())
        or (    not (%3$L = any ((select app.ai_denied_objects())::text[]))
            and id <> all ((select app.ai_excluded_records(%3$L))::uuid[])
            and (record_type_id is null or record_type_id <> all ((select app.ai_excluded_types())::uuid[]))%4$s
            and (   (select app.ai_scope()) = 'all'
                 or owner_id = (select app.user_id())%5$s
                 or ((select app.ai_scope()) = 'team' and team_id = any ((select app.team_ids())::uuid[])))))$p$,
      t.tbl || '_ai_egress', t.tbl, t.obj,
      case t.tbl when 'activities' then E'\n            and id <> all ((select app.ai_hidden_activities())::uuid[])'
                 when 'tasks' then E'\n            and id <> all ((select app.ai_hidden_tasks())::uuid[])' else '' end,
      case t.tbl when 'tasks' then E'\n                 or assignee_id = (select app.user_id())' else '' end);
  end loop;
end $$;

drop policy records_ai_egress on records;
create policy records_ai_egress on records as restrictive for all to terr_app using (
  not (select app.external())
  or (    not (object_type = any ((select app.ai_denied_objects())::text[]))
      and id <> all ((select app.ai_excluded_records(null))::uuid[])
      and (record_type_id is null or record_type_id <> all ((select app.ai_excluded_types())::uuid[]))
      and (   (select app.ai_scope()) = 'all'
           or owner_id = (select app.user_id())
           or ((select app.ai_scope()) = 'team' and team_id = any ((select app.team_ids())::uuid[])))));
