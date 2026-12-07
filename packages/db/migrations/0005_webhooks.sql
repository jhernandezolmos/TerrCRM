-- 0005 webhooks (D13): tenant endpoints and a per-delivery log the worker drains.
-- outbox (0001) -> worker dispatcher fans each event out to matching endpoints as webhook_deliveries
-- (same transaction marks the event dispatched) -> worker sender POSTs, signs, retries with backoff.
-- Endpoint secrets are sealed (AES-256-GCM, TERR_WEBHOOK_KEY); the worker (terr_system) unseals to sign.

create table webhook_endpoints (
  tenant_id       uuid not null references tenants(id),
  id              uuid not null,
  url             text not null check (url ~ '^https?://' and length(url) <= 2048),
  description     text,
  event_types     text[] not null check (cardinality(event_types) > 0),  -- e.g. {account.create} or {*}
  secret_enc      text not null,
  active          boolean not null default true,
  disabled_reason text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  primary key (tenant_id, id)
);

create table webhook_deliveries (
  tenant_id        uuid not null,
  id               uuid not null,
  endpoint_id      uuid not null,
  event_id         uuid not null,                -- outbox id: sent as Terr-Webhook-Id, stable across retries
  event_type       text not null,
  payload          jsonb not null,
  status           text not null default 'pending' check (status in ('pending', 'delivered', 'dead')),
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),  -- also the claim lease while a send is in flight
  last_status_code integer,
  last_error       text,                          -- error class only, never a response body
  created_at       timestamptz not null default now(),
  delivered_at     timestamptz,
  primary key (tenant_id, id),
  unique (tenant_id, endpoint_id, event_id),
  foreign key (tenant_id, endpoint_id) references webhook_endpoints (tenant_id, id) on delete cascade
);
create index webhook_deliveries_due on webhook_deliveries (next_attempt_at) where status = 'pending';

do $$
declare t text;
begin
  foreach t in array array['webhook_endpoints', 'webhook_deliveries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I to terr_app using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id())', t || '_tenant', t);
    execute format('create policy %I on %I to terr_system using (true) with check (true)', t || '_system', t);
  end loop;
end $$;

-- Endpoint management is an admin command (milestone B); tenants can read their delivery log.
grant select, insert, update, delete on webhook_endpoints to terr_app;
grant select on webhook_deliveries to terr_app;
grant select, update on webhook_endpoints to terr_system;
grant select, insert, update on webhook_deliveries to terr_system;

-- Proposal expiry runs in the worker as terr_system (policy exists since 0001).
