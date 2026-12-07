-- 0013 languages (docs/domain-model.md §7, D10, D20): each user's interface language and time zone, each tenant's
-- default language and currency, and label resolution user → tenant → English → any. Interface languages are
-- en / es / de (D10); record data (a contact's `language`) still takes any ISO code.

alter table users
  add column locale   text check (locale in ('en', 'es', 'de')),   -- null: the tenant's default
  add column timezone text;                                         -- IANA name; null: UTC

-- A time zone must be one Postgres knows (IANA names).
create or replace function app.check_timezone() returns trigger language plpgsql as $$
begin
  if new.timezone is not null and not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'unknown time zone' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger users_timezone before insert or update of timezone on users for each row execute function app.check_timezone();

-- Members only ever change their own row, and only these columns (0001 granted update on every column and the
-- users_visible policy let a member update any member it can see).
create policy users_update_self on users as restrictive for update to terr_app using (id = app.user_id()) with check (id = app.user_id());
revoke update on users from terr_app;
grant update (locale, timezone) on users to terr_app;

alter table tenants
  add column default_locale   text not null default 'en' check (default_locale in ('en', 'es', 'de')),
  add column default_currency text check (default_currency ~ '^[A-Z]{3}$');   -- deals without a pipeline currency

-- Tenant settings: tenant admins only (the command layer checks the same; this is the backstop). tenant_self (0001)
-- already limits rows to the caller's tenant.
create policy tenants_update_admin_only on tenants as restrictive for update to terr_app
  using (app.perm_rank('tenant', 'admin') = 3) with check (app.perm_rank('tenant', 'admin') = 3);
grant update (default_locale, default_currency) on tenants to terr_app;

-- A label in the given language, else the tenant's default, else English, else any (D20). For SQL that sorts or
-- searches by label; the command layer resolves labels the same way (packages/domain/src/languages.ts).
create or replace function app.label(l jsonb, locale text) returns text
  language sql stable as $$
  select coalesce(l ->> locale,
                  l ->> (select default_locale from tenants where id = app.tenant_id()),
                  l ->> 'en',
                  (select value from jsonb_each_text(l) order by key limit 1))
$$;
