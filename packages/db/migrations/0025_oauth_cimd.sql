-- 0025 OAuth Client ID Metadata Documents (C7, D37): a client may be identified by an https URL whose JSON document
-- Terr fetches (through the SSRF guard) instead of registering. Such clients are stored like registered ones, as
-- `cimd`, with when the document was fetched and how long it is trusted.
alter table oauth_clients drop constraint oauth_clients_id_check;
alter table oauth_clients drop constraint oauth_clients_registered_via_check;
alter table oauth_clients
  add column fetched_at  timestamptz,
  add column fresh_until timestamptz,
  add constraint oauth_clients_registered_via_check check (registered_via in ('dcr', 'operator', 'cimd')),
  add constraint oauth_clients_id_check check (
    case registered_via
      when 'cimd' then id ~ '^https://[^/?#]+/[^?#]*$' and length(id) <= 2000 and fresh_until is not null
      else id ~ '^[A-Za-z0-9_-]{16,64}$'
    end);
grant update (name, redirect_uris, fetched_at, fresh_until) on oauth_clients to terr_system;
