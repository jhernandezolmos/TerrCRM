-- 0026 Direct writes over MCP (C8, D39): a tenant admin may allow connections to change records without a proposal.
-- Off by default per tenant; then each person chooses it per connection (OAuth consent or personal token). A
-- connection writes directly only while BOTH are on: the resolvers below return the AND, so switching the tenant
-- off stops direct writes at once without touching any connection. Deletes, merges, sharing, settings, approvals and
-- schema stay what they were (forbidden or proposals); permissions, field rules, the AI policy and RLS still apply.
alter table tenants add column mcp_direct_writes boolean not null default false;
grant update (mcp_direct_writes) on tenants to terr_app;

alter table oauth_grants
  add column direct_writes boolean not null default false,
  add constraint oauth_grants_direct_writes_check check (not direct_writes or profile <> 'read');
alter table mcp_tokens
  add column direct_writes boolean not null default false,
  add constraint mcp_tokens_direct_writes_check check (not direct_writes or profile <> 'read');
-- People may switch direct writes off on their own connections (only ever narrowing: the command checks it).
grant update (direct_writes) on mcp_tokens to terr_app;
grant select (direct_writes), update (direct_writes) on oauth_grants to terr_app;

-- Consent page: which tenants a person may connect to, and whether each allows direct writes.
drop function app.oauth_tenants(uuid);
create function app.oauth_tenants(uid uuid) returns table (tenant_id uuid, name text, direct_writes boolean)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select t.id, t.name, t.mcp_direct_writes from memberships m join tenants t on t.id = m.tenant_id
   where m.user_id = uid and t.status = 'active' and t.mcp_enabled order by t.name
$$;
revoke all on function app.oauth_tenants(uuid) from public;
grant execute on function app.oauth_tenants(uuid) to terr_system;

drop function app.resolve_mcp_token(bytea);
create function app.resolve_mcp_token(h bytea)
  returns table (tenant_id uuid, token_id uuid, user_id uuid, profile text, objects jsonb, record_scope text, direct_writes boolean)
  language plpgsql volatile security definer set search_path = pg_catalog, public as $$
begin
  return query
    update mcp_tokens t set last_used_at = now()
      from tenants tn
     where t.token_hash = h and t.revoked_at is null and t.expires_at > now()
       and tn.id = t.tenant_id and tn.mcp_enabled and tn.status = 'active'
     returning t.tenant_id, t.id, t.user_id, t.profile, t.objects, t.record_scope, t.direct_writes and tn.mcp_direct_writes;
end $$;
revoke all on function app.resolve_mcp_token(bytea) from public;
grant execute on function app.resolve_mcp_token(bytea) to terr_app;

drop function app.resolve_oauth_token(bytea);
create function app.resolve_oauth_token(h bytea)
  returns table (tenant_id uuid, grant_id uuid, user_id uuid, client_id text, profile text, objects jsonb, record_scope text, direct_writes boolean)
  language plpgsql volatile security definer set search_path = pg_catalog, public as $$
begin
  return query
    update oauth_grants g set last_used_at = now()
      from oauth_tokens tk, tenants tn
     where tk.token_hash = h and tk.kind = 'access' and tk.expires_at > now()
       and g.tenant_id = tk.tenant_id and g.id = tk.grant_id and g.revoked_at is null
       and (g.expires_at is null or g.expires_at > now())
       and tn.id = g.tenant_id and tn.status = 'active' and tn.mcp_enabled
     returning g.tenant_id, g.id, g.user_id, g.client_id, g.profile, g.objects, g.record_scope, g.direct_writes and tn.mcp_direct_writes;
end $$;
revoke all on function app.resolve_oauth_token(bytea) from public;
grant execute on function app.resolve_oauth_token(bytea) to terr_app;
