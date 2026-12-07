-- 0016 Search (docs/domain-model.md §9, D25).
-- Full text: a generated `search` tsvector on accounts, contacts, deals, activities and custom records, `simple`
-- configuration over unaccented lower-case text (records mix EN/ES/DE), GIN indexes. Fields sit in weight groups
-- (A names, B email/domain/body, C phones) so a search can leave out a group whose fields the caller may not see.
-- Semantic: `embeddings` of activities (notes, calls, meetings) per model, filled by the worker for tenants that
-- turned semantic search on; rows visible only with their activity. Off for every tenant by default (spike 7).

create extension if not exists unaccent;

-- Immutable so generated columns can use it (the dictionary is named with its schema).
create function app.search_text(t text) returns text
  language sql immutable parallel safe
  as $$ select lower(public.unaccent('public.unaccent'::regdictionary, coalesce(t, ''))) $$;

-- Emails and domains are one token for the `simple` parser; also index their parts so "acme" finds ana@acme.example.
create function app.search_parts(t text) returns text
  language sql immutable parallel safe
  as $$ select coalesce(t, '') || ' ' || regexp_replace(coalesce(t, ''), '[@._-]+', ' ', 'g') $$;

alter table accounts add column search tsvector generated always as (
  setweight(to_tsvector('simple', app.search_text(name)), 'A') ||
  setweight(to_tsvector('simple', app.search_text(app.search_parts(domain))), 'B')
) stored;
alter table contacts add column search tsvector generated always as (
  setweight(to_tsvector('simple', app.search_text(coalesce(first_name, '') || ' ' || last_name)), 'A') ||
  setweight(to_tsvector('simple', app.search_text(app.search_parts(email))), 'B') ||
  setweight(to_tsvector('simple', app.search_text(coalesce(phone, '') || ' ' || coalesce(mobile, ''))), 'C')
) stored;
alter table deals add column search tsvector generated always as (
  setweight(to_tsvector('simple', app.search_text(name)), 'A')
) stored;
alter table activities add column search tsvector generated always as (
  setweight(to_tsvector('simple', app.search_text(subject)), 'A') ||
  setweight(to_tsvector('simple', app.search_text(body)), 'B')
) stored;
alter table records add column search tsvector generated always as (
  setweight(to_tsvector('simple', app.search_text(name)), 'A')
) stored;

create index accounts_search on accounts using gin (search);
create index contacts_search on contacts using gin (search);
create index deals_search on deals using gin (search);
create index activities_search on activities using gin (search);
create index records_search on records using gin (search);

-- Semantic search switch, per tenant (tenant admins, through tenant.update_settings).
alter table tenants add column semantic_search boolean not null default false;
grant update (semantic_search) on tenants to terr_app;

create table embeddings (
  tenant_id       uuid not null references tenants(id),
  object_type     text not null check (object_type = 'activity'),
  record_id       uuid not null,
  chunk           integer not null default 0 check (chunk >= 0),
  model           text not null check (length(model) between 1 and 200),
  dims            integer not null check (dims between 1 and 4096),
  content_sha256  text not null,
  embedding       vector not null,
  created_at      timestamptz not null default now(),
  primary key (tenant_id, object_type, record_id, model, chunk),
  foreign key (tenant_id, record_id) references activities (tenant_id, id) on delete cascade,
  check (vector_dims(embedding) = dims)
);
-- One HNSW index per model in use, created when spike 7 picks the model and its size, e.g.
--   create index on embeddings using hnsw ((embedding::vector(768)) vector_cosine_ops) where model = '<model>';

alter table embeddings enable row level security;
alter table embeddings force row level security;
-- A person sees an embedding only while they can see its activity (RLS on activities applies inside the check).
create policy embeddings_read on embeddings for select to terr_app using (
  tenant_id = app.tenant_id()
  and exists (select 1 from activities a where a.tenant_id = embeddings.tenant_id and a.id = embeddings.record_id and a.deleted_at is null)
);
grant select on embeddings to terr_app;
create policy embeddings_system on embeddings for all to terr_system using (true) with check (true);
grant select, insert, update, delete on embeddings to terr_system;

-- The worker reads what it embeds: an activity's subject and body, only in tenants with semantic search on, and the
-- field metadata that says whether those fields are restricted (restricted fields are never embedded).
create policy activities_system_embed on activities for select to terr_system using (
  exists (select 1 from tenants t where t.id = activities.tenant_id and t.semantic_search)
);
grant select (tenant_id, id, status, subject, body, deleted_at) on activities to terr_system;
create policy field_definitions_system_read on field_definitions for select to terr_system using (true);
grant select (tenant_id, object_id, api_name, sensitivity) on field_definitions to terr_system;
create policy object_definitions_system_read on object_definitions for select to terr_system using (true);
grant select (tenant_id, id, api_name) on object_definitions to terr_system;
