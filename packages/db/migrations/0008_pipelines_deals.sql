-- 0008 pipelines, stages, deals (docs/domain-model.md §4.3, §4.4, §6; D15): deals belong to an account, stages may
-- require fields and mark deals stale after N days, every stage change is recorded, deals list their buying
-- committee. Pipelines and stages are configuration: readable with `pipeline:read`, changed with `pipeline:admin`.

create table pipelines (
  tenant_id   uuid not null references tenants(id),
  id          uuid not null,
  api_name    text not null check (api_name ~ '^[a-z][a-z0-9_]*$'),
  label       jsonb not null check (jsonb_typeof(label) = 'object'),   -- {"en": ..., "es": ..., "de": ...}
  object      text not null default 'deal' check (object = 'deal'),
  is_default  boolean not null default false,
  currency    text check (currency ~ '^[A-Z]{3}$'),
  active      boolean not null default true,
  position    integer not null default 0,
  version     integer not null default 1,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, api_name)
);
create unique index pipelines_one_default on pipelines (tenant_id) where is_default;

create table pipeline_stages (
  tenant_id        uuid not null references tenants(id),
  id               uuid not null,
  pipeline_id      uuid not null,
  api_name         text not null check (api_name ~ '^[a-z][a-z0-9_]*$'),
  label            jsonb not null check (jsonb_typeof(label) = 'object'),
  position         integer not null,
  probability      integer not null check (probability between 0 and 100),
  kind             text not null check (kind in ('open', 'won', 'lost')),
  rotting_days     integer check (rotting_days > 0),          -- null = never stale
  required_fields  text[] not null default '{}' check (array_position(required_fields, null) is null),
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, pipeline_id, api_name),
  unique (tenant_id, pipeline_id, id),                         -- target of deals' (pipeline, stage) FK
  foreign key (tenant_id, pipeline_id) references pipelines (tenant_id, id)
);
create index pipeline_stages_pipeline on pipeline_stages (tenant_id, pipeline_id, position);

create table deals (
  tenant_id         uuid not null references tenants(id),
  id                uuid not null,
  name              text not null check (length(trim(name)) > 0),
  account_id        uuid not null,                             -- D15: required
  pipeline_id       uuid not null,
  stage_id          uuid not null,
  status            text not null default 'open' check (status in ('open', 'won', 'lost')),  -- from the stage (trigger)
  amount            numeric(18, 2) check (amount >= 0),
  currency          text check (currency ~ '^[A-Z]{3}$'),
  close_date        date,
  probability       integer check (probability between 0 and 100),
  lost_reason       text,
  next_step         text,
  next_step_date    date,
  description       text,
  stage_changed_at  timestamptz not null default now(),        -- days in stage, stale deals
  owner_id          uuid not null,
  team_id           uuid,
  custom            jsonb not null default '{}',
  version           integer not null default 1,
  external_id       text,
  source            text,
  created_at        timestamptz not null default now(),
  created_by        uuid,
  updated_at        timestamptz not null default now(),
  updated_by        uuid,
  deleted_at        timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, account_id) references accounts (tenant_id, id),
  foreign key (tenant_id, pipeline_id, stage_id) references pipeline_stages (tenant_id, pipeline_id, id),
  foreign key (tenant_id, team_id) references teams (tenant_id, id),
  check (amount is null or currency is not null),
  check (status <> 'lost' or lost_reason is not null)
);
create index deals_owner on deals (tenant_id, owner_id);
create index deals_team on deals (tenant_id, team_id);
create index deals_account on deals (tenant_id, account_id);
create index deals_stage on deals (tenant_id, pipeline_id, stage_id) where deleted_at is null;
create unique index deals_external on deals (tenant_id, source, external_id) where external_id is not null;

create table deal_contacts (
  tenant_id   uuid not null references tenants(id),
  deal_id     uuid not null,
  contact_id  uuid not null,
  role        text not null default 'other' check (role in ('decision_maker', 'champion', 'user', 'other')),
  created_at  timestamptz not null default now(),
  primary key (tenant_id, deal_id, contact_id),
  foreign key (tenant_id, deal_id) references deals (tenant_id, id),
  foreign key (tenant_id, contact_id) references contacts (tenant_id, id)
);
create index deal_contacts_contact on deal_contacts (tenant_id, contact_id);

-- Append-only; written only by the trigger below (terr_app has no insert grant).
create table deal_stage_history (
  tenant_id      uuid not null references tenants(id),
  id             uuid not null default uuidv7(),
  deal_id        uuid not null,
  from_stage_id  uuid,
  to_stage_id    uuid not null,
  changed_at     timestamptz not null default now(),
  changed_by     uuid,
  amount         numeric(18, 2),
  probability    integer,
  primary key (tenant_id, id),
  foreign key (tenant_id, deal_id) references deals (tenant_id, id)
);
create index deal_stage_history_deal on deal_stage_history (tenant_id, deal_id, changed_at);

-- Status follows the stage; a new stage restarts the clock and must have its required fields (columns or custom).
create or replace function app.deal_stage_rules() returns trigger language plpgsql as $$
declare
  st pipeline_stages%rowtype;
  f text;
  v jsonb;
  missing text[] := '{}';
begin
  select * into st from pipeline_stages where tenant_id = new.tenant_id and id = new.stage_id;
  if not found then
    return new;  -- the composite FK reports it
  end if;
  new.status := st.kind;
  if new.probability is null then
    new.probability := st.probability;
  end if;
  if tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id then
    new.stage_changed_at := now();
    foreach f in array st.required_fields loop
      v := coalesce(to_jsonb(new) -> f, new.custom -> f);
      if v is null or v = 'null'::jsonb or v = '""'::jsonb then
        missing := missing || f;
      end if;
    end loop;
    if cardinality(missing) > 0 then
      raise exception 'stage requires fields' using errcode = 'check_violation', detail = array_to_string(missing, ',');
    end if;
  end if;
  return new;
end
$$;
create trigger deals_stage_rules before insert or update of stage_id, pipeline_id on deals
  for each row execute function app.deal_stage_rules();

-- Runs as the migration owner so terr_app needs no insert right on the history (it cannot forge entries).
create or replace function app.deal_stage_history() returns trigger language plpgsql security definer
  set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' or new.stage_id is distinct from old.stage_id then
    insert into deal_stage_history (tenant_id, deal_id, from_stage_id, to_stage_id, changed_by, amount, probability)
    values (new.tenant_id, new.id, case when tg_op = 'UPDATE' then old.stage_id end, new.stage_id,
            nullif(current_setting('app.user_id', true), '')::uuid, new.amount, new.probability);
  end if;
  return null;
end
$$;
create trigger deals_stage_history after insert or update of stage_id on deals
  for each row execute function app.deal_stage_history();

-- An account with open deals cannot be soft-deleted (D15). Counts deals the caller may not see, so it runs as the
-- owner, scoped to the caller's tenant, and reveals only yes/no.
create or replace function app.account_has_open_deals(acc uuid) returns boolean language sql stable security definer
  set search_path = public, pg_temp as $$
  select exists (select 1 from deals where tenant_id = app.tenant_id() and account_id = acc and status = 'open' and deleted_at is null)
$$;
create or replace function app.account_delete_guard() returns trigger language plpgsql as $$
begin
  if old.deleted_at is null and new.deleted_at is not null and app.account_has_open_deals(new.id) then
    raise exception 'account has open deals' using errcode = 'restrict_violation';
  end if;
  return new;
end
$$;
create trigger accounts_delete_guard before update of deleted_at on accounts
  for each row execute function app.account_delete_guard();

-- RLS ------------------------------------------------------------------------------------------------------
alter table pipelines enable row level security;
alter table pipelines force row level security;
create policy pipelines_read on pipelines for select to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('pipeline', 'read') > 0);
create policy pipelines_admin on pipelines for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('pipeline', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.perm_rank('pipeline', 'admin') = 3);
grant select, insert, update on pipelines to terr_app;

alter table pipeline_stages enable row level security;
alter table pipeline_stages force row level security;
create policy pipeline_stages_read on pipeline_stages for select to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('pipeline', 'read') > 0);
create policy pipeline_stages_admin on pipeline_stages for all to terr_app
  using (tenant_id = app.tenant_id() and app.perm_rank('pipeline', 'admin') = 3)
  with check (tenant_id = app.tenant_id() and app.perm_rank('pipeline', 'admin') = 3);
grant select, insert, update, delete on pipeline_stages to terr_app;

alter table deals enable row level security;
alter table deals force row level security;
create policy deals_read on deals for select to terr_app
  using (tenant_id = app.tenant_id() and app.can_read('deal', id, owner_id, team_id));
create policy deals_insert on deals for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.can_create('deal', owner_id, team_id));
create policy deals_update on deals for update to terr_app
  using (tenant_id = app.tenant_id() and app.can_edit('deal', id, owner_id, team_id))
  with check (tenant_id = app.tenant_id() and app.can_edit('deal', id, owner_id, team_id));
-- Only for the security-definer helpers above when the owner role runs them (forced RLS applies to it too).
create policy deals_owner_check on deals for select to terr_owner using (tenant_id = app.tenant_id());
grant select, insert, update on deals to terr_app;

alter table deal_contacts enable row level security;
alter table deal_contacts force row level security;
create policy deal_contacts_read on deal_contacts for select to terr_app using (
  tenant_id = app.tenant_id()
  and exists (select 1 from deals d where d.tenant_id = deal_contacts.tenant_id and d.id = deal_contacts.deal_id));
create policy deal_contacts_write on deal_contacts for all to terr_app
  using (
    tenant_id = app.tenant_id()
    and exists (select 1 from deals d where d.tenant_id = deal_contacts.tenant_id and d.id = deal_contacts.deal_id
                  and app.can_edit('deal', d.id, d.owner_id, d.team_id)))
  with check (
    tenant_id = app.tenant_id()
    and exists (select 1 from deals d where d.tenant_id = deal_contacts.tenant_id and d.id = deal_contacts.deal_id
                  and app.can_edit('deal', d.id, d.owner_id, d.team_id))
    and exists (select 1 from contacts c where c.tenant_id = deal_contacts.tenant_id and c.id = deal_contacts.contact_id));
grant select, insert, update, delete on deal_contacts to terr_app;

alter table deal_stage_history enable row level security;
alter table deal_stage_history force row level security;
create policy deal_stage_history_read on deal_stage_history for select to terr_app using (
  tenant_id = app.tenant_id()
  and exists (select 1 from deals d where d.tenant_id = deal_stage_history.tenant_id and d.id = deal_stage_history.deal_id));
create policy deal_stage_history_owner on deal_stage_history for insert to terr_owner with check (tenant_id = app.tenant_id());
grant select on deal_stage_history to terr_app;

-- deals can be shared (0006 helpers).
create or replace function app.record_table(obj text) returns text
  language sql immutable as $$
  select case obj when 'account' then 'accounts' when 'contact' then 'contacts' when 'deal' then 'deals' end
$$;
