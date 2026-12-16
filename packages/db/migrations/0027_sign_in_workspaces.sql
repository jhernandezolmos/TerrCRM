-- Before picking a tenant there is no RLS context. Only the auth service may list
-- active memberships for the identity of a fully authenticated session.
create function app.sign_in_workspaces(uid uuid) returns table (id uuid, name text)
  language sql stable security definer set search_path = pg_catalog as $$
  select t.id, t.name from public.memberships m join public.tenants t on t.id = m.tenant_id
  where m.user_id = uid and t.status = 'active' order by t.name, t.id
$$;
revoke all on function app.sign_in_workspaces(uuid) from public;
grant execute on function app.sign_in_workspaces(uuid) to terr_system;
