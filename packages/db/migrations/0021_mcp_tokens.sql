-- 0021 MCP over HTTP (C3, D33): personal access tokens for MCP clients and scripts, and the tenant switch.
-- A token is shown once; only its SHA-256 is stored. It acts as its person, capped by its profile (`read` or
-- `write-propose`) and the tenant's AI policy (D31); every write becomes a proposal a person approves.
-- OAuth clients (next item) will issue their own opaque tokens (D30).

create table mcp_tokens (
  tenant_id     uuid not null references tenants(id),
  id            uuid not null,
  user_id       uuid not null references users(id),
  label         text not null check (length(trim(label)) between 1 and 100),
  profile       text not null check (profile in ('read', 'write-propose')),
  token_hash    bytea not null unique check (length(token_hash) = 32),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  last_used_at  timestamptz,
  primary key (tenant_id, id),
  check (expires_at > created_at)
);
create index mcp_tokens_user on mcp_tokens (tenant_id, user_id);

-- People see and manage their own tokens, from the UI only (never over MCP: no token can mint or list tokens).
alter table mcp_tokens enable row level security;
alter table mcp_tokens force row level security;
create policy mcp_tokens_own on mcp_tokens for all to terr_app
  using (tenant_id = (select app.tenant_id()) and user_id = (select app.user_id()) and not (select app.external()))
  with check (tenant_id = (select app.tenant_id()) and user_id = (select app.user_id()) and not (select app.external()));
grant select, insert, update (revoked_at) on mcp_tokens to terr_app;
create policy mcp_tokens_system on mcp_tokens to terr_system using (true);
grant select, delete on mcp_tokens to terr_system;

-- Who a bearer token is: owner-run because there is no tenant context yet. Only an exact hash of a live token in an
-- active tenant with MCP switched on answers; the use is stamped (to the minute, to keep writes low).
create function app.resolve_mcp_token(h bytea)
  returns table (tenant_id uuid, token_id uuid, user_id uuid, profile text)
  language plpgsql volatile security definer set search_path = pg_catalog, public as $$
begin
  return query
    update mcp_tokens t set last_used_at = now()
      from tenants tn
     where t.token_hash = h and t.revoked_at is null and t.expires_at > now()
       and tn.id = t.tenant_id and tn.mcp_enabled and tn.status = 'active'
     returning t.tenant_id, t.id, t.user_id, t.profile;
end $$;
revoke all on function app.resolve_mcp_token(bytea) from public;
grant execute on function app.resolve_mcp_token(bytea) to terr_app;

-- Tenant admins switch MCP on and off for their tenant (it stays off by default; suspension turns it off).
grant update (mcp_enabled, mcp_beta_tools) on tenants to terr_app;
