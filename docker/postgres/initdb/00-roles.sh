#!/bin/bash
# Creates Terr's three roles once, on first init of the data volume. Passwords come from env (.env locally,
# SSM SecureString on AWS). terr_app: no superuser, no BYPASSRLS (checked again by the api at startup).
# terr_owner: BYPASSRLS, so its SECURITY DEFINER functions work under FORCE RLS (D38; also checked at startup).
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres -d terr \
  -v owner_pw="$TERR_OWNER_PASSWORD" -v app_pw="$TERR_APP_PASSWORD" -v system_pw="$TERR_SYSTEM_PASSWORD" <<'SQL'
-- terr_owner runs migrations only and owns the SECURITY DEFINER functions, which must see rows across tenants
-- under FORCE RLS (D38). It owns every table, so it could switch their RLS off anyway: BYPASSRLS adds no real power.
create role terr_owner login password :'owner_pw' nosuperuser bypassrls;
create role terr_app login password :'app_pw' nosuperuser nobypassrls nocreatedb nocreaterole;
create role terr_system login password :'system_pw' nosuperuser nobypassrls nocreatedb nocreaterole;
alter database terr owner to terr_owner;
alter schema public owner to terr_owner;
create extension if not exists vector;
create extension if not exists unaccent;  -- full-text search (0016, D25); trusted, but created here like vector
SQL
