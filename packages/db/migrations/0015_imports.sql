-- 0015 CSV import (docs/domain-model.md §8, D22, D23): saved column mappings, import jobs (dry run, then run) with a
-- per-row report, run in the background by the worker as the importing user. Every row goes through the normal
-- record commands (permissions, validation, duplicates, audit). The uploaded file is kept only until its run ends.

create table import_mappings (
  tenant_id    uuid not null references tenants(id),
  id           uuid not null,
  object_type  text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  name         text not null check (length(trim(name)) between 1 and 100),
  columns      jsonb not null check (jsonb_typeof(columns) = 'object'),    -- CSV header -> target field
  defaults     jsonb not null default '{}' check (jsonb_typeof(defaults) = 'object'),
  source       text not null default 'csv' check (source ~ '^[a-z0-9][a-z0-9_.:-]{0,62}$'),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  version      integer not null default 1,
  primary key (tenant_id, id),
  unique (tenant_id, object_type, name)
);

create table import_jobs (
  tenant_id     uuid not null references tenants(id),
  id            uuid not null,
  mode          text not null check (mode in ('preview', 'run')),
  preview_id    uuid,                             -- a run repeats this preview's file and mapping
  object_type   text not null,
  file_name     text not null,
  file_sha256   text not null,
  content       text,                             -- the CSV; cleared when the run finishes (personal data)
  row_count     integer not null check (row_count between 0 and 50000),
  mapping       jsonb not null,                   -- snapshot: {columns, defaults, source}
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  counts        jsonb not null default '{}',      -- {create, update, skip, error}
  report        jsonb not null default '[]',      -- [{row, action, id?, message?, details?}]
  error         text,                             -- job-level failure (no values)
  errors_csv    text,                             -- the failed rows plus a terr_error column; cleared by import.discard
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, preview_id) references import_jobs (tenant_id, id),
  check (mode = 'run' or preview_id is null),
  check (octet_length(content) <= 20 * 1024 * 1024)
);
create index import_jobs_queue on import_jobs (created_at) where status = 'queued';
-- One run per preview.
create unique index import_jobs_one_run on import_jobs (tenant_id, preview_id) where mode = 'run';

-- A member sees and starts only their own imports; mappings are shared within the tenant and changed by their author.
alter table import_mappings enable row level security;
alter table import_mappings force row level security;
create policy import_mappings_read on import_mappings for select to terr_app using (tenant_id = app.tenant_id());
create policy import_mappings_insert on import_mappings for insert to terr_app
  with check (tenant_id = app.tenant_id() and created_by = app.user_id());
create policy import_mappings_update on import_mappings for update to terr_app
  using (tenant_id = app.tenant_id() and created_by = app.user_id()) with check (tenant_id = app.tenant_id() and created_by = app.user_id());
grant select, insert, update on import_mappings to terr_app;

alter table import_jobs enable row level security;
alter table import_jobs force row level security;
create policy import_jobs_own on import_jobs for all to terr_app
  using (tenant_id = app.tenant_id() and created_by = app.user_id())
  with check (tenant_id = app.tenant_id() and created_by = app.user_id());
grant select, insert, update on import_jobs to terr_app;
-- The worker finds queued jobs across tenants, then works each one as its user (terr_app, RLS).
create policy import_jobs_system on import_jobs for all to terr_system using (true) with check (true);
grant select, update on import_jobs to terr_system;
