-- 0014 duplicate checks (docs/domain-model.md §8, D22): contacts by normalised email; accounts by normalised domain
-- and by exact normalised name. Matches the caller can see come back with their ids; matches they cannot see are
-- only counted (the caller learns a duplicate exists, not which record or whose).

-- Name as compared for duplicates: lower case, trimmed, inner whitespace collapsed.
create or replace function app.norm_name(t text) returns text
  language sql immutable parallel safe as $$ select regexp_replace(lower(trim(t)), '\s+', ' ', 'g') $$;

create index accounts_norm_name on accounts (tenant_id, app.norm_name(name)) where deleted_at is null;

-- Runs as the owner so it also counts records the caller cannot read; visibility is app.can_read with the caller's
-- context (perms, teams, shares). Returns at most 20 rows; `id` is null for a match the caller cannot see.
create or replace function app.duplicate_matches(obj text, p_email text, p_domain text, p_name text)
  returns table (id uuid, matched_on text)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if obj = 'contact' then
    return query
      select case when app.can_read('contact', c.id, c.owner_id, c.team_id) then c.id end, 'email'::text
        from contacts c
       where c.tenant_id = app.tenant_id() and c.deleted_at is null
         and p_email is not null and lower(c.email) = lower(trim(p_email))
       order by c.id limit 20;
  elsif obj = 'account' then
    return query
      select case when app.can_read('account', a.id, a.owner_id, a.team_id) then a.id end,
             case when p_domain is not null and a.domain = p_domain then 'domain' else 'name' end
        from accounts a
       where a.tenant_id = app.tenant_id() and a.deleted_at is null
         and ((p_domain is not null and a.domain = p_domain)
           or (p_name is not null and app.norm_name(a.name) = app.norm_name(p_name)))
       order by a.id limit 20;
  else
    raise exception 'no duplicate rules for %', obj using errcode = 'invalid_parameter_value';
  end if;
end
$$;
revoke all on function app.duplicate_matches(text, text, text, text) from public;
grant execute on function app.duplicate_matches(text, text, text, text) to terr_app;

-- The owner-run check evaluates app.can_read, which reads shares and object definitions (0012 gave the latter).
create policy record_shares_owner_read on record_shares for select to terr_owner using (tenant_id = app.tenant_id());
