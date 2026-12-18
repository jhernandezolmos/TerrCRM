-- W3. Keep the two fingerprints beside each preview. Legacy previews must be
-- repeated, never implicitly trusted. No file cells are in either fingerprint.
alter table import_mappings
  add column transforms jsonb not null default '{}' check(jsonb_typeof(transforms)='object'),
  add column reviewed_version integer,
  add column source_hash text,
  add column target_hash text,
  add column checked_at timestamptz,
  add column sensitive_hash text;

alter table import_jobs
  add column mapping_id uuid,
  add column mapping_version integer,
  add column review jsonb check (jsonb_typeof(review)='object'),
  add foreign key (tenant_id,mapping_id) references import_mappings (tenant_id,id);

-- Persist progress in the same transaction as the commands. A lost session
-- releases the worker's advisory lock and a replacement continues at next_row.
alter table import_jobs add column next_row integer not null default 0
  check(next_row between 0 and row_count);
