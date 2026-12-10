-- 0022 OAuth 2.1 authorization server for MCP clients (C4, D34): authorization code + PKCE (S256) for public
-- clients, rotating refresh tokens, opaque tokens stored only as SHA-256 (D30). Only terr_system (the API's auth
-- connection) touches these tables, except that people list and revoke their own grants through the command layer.
--   oauth_clients  registered apps (dynamic registration, RFC 7591, or by the operator). Not per tenant.
--   oauth_grants   one person's consent for one client in one tenant, with the profile they chose. Revoking it ends
--                  every token issued under it (the "connection").
--   oauth_codes    one-use authorization codes, 60 s.
--   oauth_tokens   access (1 h) and refresh (30 d, one use: each refresh returns a new one; a reused one revokes the grant).

create table oauth_clients (
  id              text primary key check (id ~ '^[A-Za-z0-9_-]{16,64}$'),
  name            text not null check (length(trim(name)) between 1 and 100),
  redirect_uris   text[] not null check (cardinality(redirect_uris) between 1 and 5),
  registered_via  text not null check (registered_via in ('dcr', 'operator')),
  created_at      timestamptz not null default now(),
  last_used_at    timestamptz
);
grant select, insert, update (last_used_at) on oauth_clients to terr_system;

create table oauth_grants (
  tenant_id     uuid not null references tenants(id),
  id            uuid not null,
  client_id     text not null references oauth_clients(id),
  -- Copied so people can see whom they connected without reading the global client list.
  client_name   text not null,
  user_id       uuid not null references users(id),
  profile       text not null check (profile in ('read', 'write-propose')),
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  primary key (tenant_id, id)
);
create index oauth_grants_user on oauth_grants (tenant_id, user_id);

create table oauth_codes (
  code_hash       bytea primary key check (length(code_hash) = 32),
  tenant_id       uuid not null,
  grant_id        uuid not null,
  redirect_uri    text not null,
  code_challenge  text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  used_at         timestamptz,
  foreign key (tenant_id, grant_id) references oauth_grants (tenant_id, id)
);

create table oauth_tokens (
  token_hash  bytea primary key check (length(token_hash) = 32),
  tenant_id   uuid not null,
  grant_id    uuid not null,
  kind        text not null check (kind in ('access', 'refresh')),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  foreign key (tenant_id, grant_id) references oauth_grants (tenant_id, id)
);
create index oauth_tokens_grant on oauth_tokens (tenant_id, grant_id);

do $$
declare t text;
begin
  foreach t in array array['oauth_grants', 'oauth_codes', 'oauth_tokens'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I to terr_system using (true) with check (true)', t || '_system', t);
    execute format('grant select, insert, update, delete on %I to terr_system', t);
  end loop;
end $$;

-- People: their own connections, from the UI only (never over MCP).
create policy oauth_grants_own on oauth_grants for select to terr_app
  using (tenant_id = (select app.tenant_id()) and user_id = (select app.user_id()) and not (select app.external()));
create policy oauth_grants_own_revoke on oauth_grants for update to terr_app
  using (tenant_id = (select app.tenant_id()) and user_id = (select app.user_id()) and not (select app.external()))
  with check (tenant_id = (select app.tenant_id()) and user_id = (select app.user_id()));
grant select (tenant_id, id, client_id, client_name, user_id, profile, created_at, last_used_at, revoked_at) on oauth_grants to terr_app;
grant update (revoked_at) on oauth_grants to terr_app;

-- The tenants a person may connect a client to: member, tenant active, MCP switched on.
create function app.oauth_tenants(uid uuid) returns table (tenant_id uuid, name text)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select t.id, t.name from memberships m join tenants t on t.id = m.tenant_id
   where m.user_id = uid and t.status = 'active' and t.mcp_enabled order by t.name
$$;
revoke all on function app.oauth_tenants(uuid) from public;
grant execute on function app.oauth_tenants(uuid) to terr_system;

-- Who an access token is (called by /mcp on terr_app, before any tenant context): live token, live grant, tenant
-- active with MCP on. The use is stamped on the grant.
create function app.resolve_oauth_token(h bytea)
  returns table (tenant_id uuid, grant_id uuid, user_id uuid, client_id text, profile text)
  language plpgsql volatile security definer set search_path = pg_catalog, public as $$
begin
  return query
    update oauth_grants g set last_used_at = now()
      from oauth_tokens tk, tenants tn
     where tk.token_hash = h and tk.kind = 'access' and tk.expires_at > now()
       and g.tenant_id = tk.tenant_id and g.id = tk.grant_id and g.revoked_at is null
       and tn.id = g.tenant_id and tn.status = 'active' and tn.mcp_enabled
     returning g.tenant_id, g.id, g.user_id, g.client_id, g.profile;
end $$;
revoke all on function app.resolve_oauth_token(bytea) from public;
grant execute on function app.resolve_oauth_token(bytea) to terr_app;
