-- 0006 sharing (D5, docs/security-model.md §2.2-§2.4, §3, §4): RLS now enforces object permissions, scopes
-- (own / team / all), per-object sharing defaults and manual shares. The command layer checks the same rules
-- first and gives clear errors; this is the backstop that holds even if the app is bypassed.
-- First shareable object: accounts. Contacts, deals, ... reuse app.can_read / app.can_edit as they arrive.

-- Context: withActor sets app.perms (the actor's permissions) and, for AI callers, app.limit (§2.7).
create or replace function app.scope_rank(perms text[], obj text, act text) returns integer
  language sql immutable as $$
  select coalesce(max(case split_part(p, ':', 3) when 'all' then 3 when 'team' then 2 when 'own' then 1 end), 0)
    from unnest(perms) p
   where split_part(p, ':', 1) in (obj, '*') and split_part(p, ':', 2) = act
$$;

-- Best scope rank the actor holds for obj/act: 3 all, 2 team, 1 own, 0 none. AI callers: min(user, limit).
create or replace function app.perm_rank(obj text, act text) returns integer
  language sql stable as $$
  select case
    when nullif(current_setting('app.limit', true), '') is null
      then app.scope_rank(coalesce(nullif(current_setting('app.perms', true), '')::text[], '{}'), obj, act)
    else least(app.scope_rank(coalesce(nullif(current_setting('app.perms', true), '')::text[], '{}'), obj, act),
               app.scope_rank(current_setting('app.limit', true)::text[], obj, act))
  end
$$;

-- Teams (one level, D5): records carry team_id; memberships.team_ids lists a user's teams.
create table teams (
  tenant_id  uuid not null references tenants(id),
  id         uuid not null,
  api_name   text not null check (api_name ~ '^[a-z][a-z0-9_]*$'),
  label      jsonb not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, api_name)
);

-- Sharing default per object (§2.3). Objects without a definition row are private.
alter table object_definitions
  add column sharing_default text not null default 'private'
    check (sharing_default in ('private', 'team_read', 'tenant_read', 'tenant_read_write'));

create or replace function app.sharing_default(obj text) returns text
  language sql stable as $$
  select coalesce((select sharing_default from object_definitions where api_name = obj and tenant_id = app.tenant_id()), 'private')
$$;

-- Manual shares (§2.4): record -> user or team, read or edit, optional expiry.
create table record_shares (
  tenant_id    uuid not null references tenants(id),
  id           uuid not null,
  object_type  text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  record_id    uuid not null,
  grantee_type text not null check (grantee_type in ('user', 'team')),
  grantee_id   uuid not null,
  access       text not null check (access in ('read', 'edit')),
  granted_by   uuid not null,
  granted_at   timestamptz not null default now(),
  expires_at   timestamptz,
  reason       text,
  rule_id      uuid,                          -- post-MVP sharing rules write here too
  primary key (tenant_id, id),
  unique (tenant_id, object_type, record_id, grantee_type, grantee_id)
);
create index record_shares_record on record_shares (tenant_id, object_type, record_id);
create index record_shares_grantee on record_shares (tenant_id, grantee_type, grantee_id);

-- An unexpired share of `access` (or better) to the current user or one of their teams.
create or replace function app.has_share(obj text, rid uuid, need text) returns boolean
  language sql stable as $$
  select exists (
    select 1 from record_shares s
     where s.tenant_id = app.tenant_id() and s.object_type = obj and s.record_id = rid
       and (s.expires_at is null or s.expires_at > now())
       and (need = 'read' or s.access = 'edit')
       and ((s.grantee_type = 'user' and s.grantee_id = app.user_id())
         or (s.grantee_type = 'team' and s.grantee_id = any (app.team_ids())))
  )
$$;

-- §3 steps 2-3 for reads: object permission required, then any source of reach.
create or replace function app.can_read(obj text, rid uuid, owner uuid, team uuid) returns boolean
  language sql stable as $$
  select app.perm_rank(obj, 'read') > 0 and (
       app.perm_rank(obj, 'read') = 3
    or (app.perm_rank(obj, 'read') = 2 and team = any (app.team_ids()))
    or owner = app.user_id()
    or app.sharing_default(obj) in ('tenant_read', 'tenant_read_write')
    or (app.sharing_default(obj) = 'team_read' and team = any (app.team_ids()))
    or app.has_share(obj, rid, 'read'))
$$;

-- ... and for edits: update permission, then scope, ownership, tenant_read_write or an edit share.
create or replace function app.can_edit(obj text, rid uuid, owner uuid, team uuid) returns boolean
  language sql stable as $$
  select app.perm_rank(obj, 'update') > 0 and (
       app.perm_rank(obj, 'update') = 3
    or (app.perm_rank(obj, 'update') = 2 and team = any (app.team_ids()))
    or owner = app.user_id()
    or app.sharing_default(obj) = 'tenant_read_write'
    or app.has_share(obj, rid, 'edit'))
$$;

-- Create: the create permission, and a new record must land inside the creator's scope.
create or replace function app.can_create(obj text, owner uuid, team uuid) returns boolean
  language sql stable as $$
  select app.perm_rank(obj, 'create') = 3
      or (app.perm_rank(obj, 'create') = 2 and (owner = app.user_id() or team = any (app.team_ids())))
      or (app.perm_rank(obj, 'create') = 1 and owner = app.user_id())
$$;

-- accounts: replace the tenant-only policy with the D5 shape.
drop policy accounts_tenant on accounts;
create policy accounts_read on accounts for select to terr_app
  using (tenant_id = app.tenant_id() and app.can_read('account', id, owner_id, team_id));
create policy accounts_insert on accounts for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.can_create('account', owner_id, team_id));
create policy accounts_update on accounts for update to terr_app
  using (tenant_id = app.tenant_id() and app.can_edit('account', id, owner_id, team_id))
  with check (tenant_id = app.tenant_id() and app.can_edit('account', id, owner_id, team_id));
create index accounts_owner on accounts (tenant_id, owner_id);
create index accounts_team on accounts (tenant_id, team_id);

-- Table behind each shareable object (one line per object as they arrive in milestone B).
create or replace function app.record_table(obj text) returns text
  language sql immutable as $$
  select case obj when 'account' then 'accounts' end
$$;

-- §2.4 "who may share" + "no escalation": the record must be visible to the caller (RLS on the record table),
-- the caller's `share` scope must cover it (own: owner; team: record's team; all), and granting or holding
-- `edit` needs edit access to the record. Reads the record table, so record_shares' SELECT policy must never
-- call it (the record policy reads record_shares: that would recurse).
create or replace function app.can_grant(obj text, rid uuid, acc text) returns boolean
  language plpgsql stable as $$
declare
  tbl text := app.record_table(obj);
  ok boolean;
begin
  if tbl is null then
    return false;
  end if;
  execute format(
    'select (case app.perm_rank($2, ''share'') when 3 then true
                                              when 2 then team_id = any (app.team_ids())
                                              when 1 then owner_id = app.user_id()
                                              else false end)
            and ($3 = ''read'' or app.can_edit($2, id, owner_id, team_id))
       from %I where tenant_id = app.tenant_id() and id = $1', tbl)
    into ok using rid, obj, acc;
  return coalesce(ok, false);
end
$$;

alter table teams enable row level security;
alter table teams force row level security;
create policy teams_tenant on teams to terr_app using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
grant select, insert, update, delete on teams to terr_app;

-- record_shares visibility. Deviation from §4 ("a user sees shares on records they can see"): that policy would
-- read the record table, whose policy reads record_shares (infinite recursion). Instead a share row is visible to
-- its grantee (user/team), its grantor, and anyone holding `share` or read-all on that object. It reveals which
-- record id is shared with whom, never the record's data.
alter table record_shares enable row level security;
alter table record_shares force row level security;
create policy record_shares_read on record_shares for select to terr_app using (
  tenant_id = app.tenant_id() and (
       (grantee_type = 'user' and grantee_id = app.user_id())
    or (grantee_type = 'team' and grantee_id = any (app.team_ids()))
    or granted_by = app.user_id()
    or app.perm_rank(object_type, 'share') > 0
    or app.perm_rank(object_type, 'read') = 3));
create policy record_shares_insert on record_shares for insert to terr_app
  with check (tenant_id = app.tenant_id() and granted_by = app.user_id() and app.can_grant(object_type, record_id, access));
-- Revoke: the grantor, or anyone whose share scope covers the record (which includes its owner with share:own).
create policy record_shares_delete on record_shares for delete to terr_app
  using (tenant_id = app.tenant_id() and (granted_by = app.user_id() or app.can_grant(object_type, record_id, 'read')));
grant select, insert, delete on record_shares to terr_app;
-- The worker removes expired shares (they already grant nothing: has_share checks expires_at).
create policy record_shares_system on record_shares to terr_system using (true) with check (true);
grant select, delete on record_shares to terr_system;
