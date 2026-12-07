-- 0007 accounts + contacts (docs/domain-model.md §3, §4.1, §4.2, §6; D14): the full account field list, contacts
-- with GDPR fields, contacts at several companies (account_contacts), owner required, team must exist.
-- Search (tsvector) arrives with B8, record types with B5.

-- accounts: owner required (D14). Rows without one take their creator; anything left fails the migration on purpose.
update accounts set owner_id = created_by where owner_id is null and created_by is not null;
alter table accounts
  alter column owner_id set not null,
  add column domain                  text check (domain ~ '^[a-z0-9.-]+$'),
  add column industry                text,
  add column phone                   text,
  add column billing_address         jsonb check (jsonb_typeof(billing_address) = 'object'),
  add column shipping_address        jsonb check (jsonb_typeof(shipping_address) = 'object'),
  add column country                 text check (country ~ '^[A-Z]{2}$'),
  add column vat_id                  text,
  add column employee_count          integer check (employee_count >= 0),
  add column annual_revenue          numeric(18, 2) check (annual_revenue >= 0),
  add column annual_revenue_currency text check (annual_revenue_currency ~ '^[A-Z]{3}$'),
  add column parent_account_id       uuid,
  add column language                text check (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  add column description             text,
  add constraint accounts_revenue_currency check (annual_revenue is null or annual_revenue_currency is not null),
  add constraint accounts_parent foreign key (tenant_id, parent_account_id) references accounts (tenant_id, id),
  add constraint accounts_not_own_parent check (parent_account_id is null or parent_account_id <> id),
  add constraint accounts_team foreign key (tenant_id, team_id) references teams (tenant_id, id);
create index accounts_domain on accounts (tenant_id, domain) where domain is not null;
create index accounts_parent on accounts (tenant_id, parent_account_id) where parent_account_id is not null;
create unique index accounts_external on accounts (tenant_id, source, external_id) where external_id is not null;

create table contacts (
  tenant_id        uuid not null references tenants(id),
  id               uuid not null,
  first_name       text,
  last_name        text not null check (length(trim(last_name)) > 0),
  email            text check (email ~ '^[^@\s]+@[^@\s]+$'),   -- personal; duplicates allowed (D14)
  phone            text,
  mobile           text,                                         -- personal
  title            text,
  account_id       uuid,                                         -- primary company, mirrors account_contacts
  language         text check (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  mailing_address  jsonb check (jsonb_typeof(mailing_address) = 'object'),  -- personal
  linkedin_url     text,
  lawful_basis     text check (lawful_basis in ('consent', 'contract', 'legitimate_interest', 'legal_obligation')),
  consent_at       timestamptz,
  consent_source   text,
  do_not_contact   boolean not null default false,
  owner_id         uuid not null,
  team_id          uuid,
  custom           jsonb not null default '{}',
  version          integer not null default 1,
  external_id      text,
  source           text,
  created_at       timestamptz not null default now(),
  created_by       uuid,
  updated_at       timestamptz not null default now(),
  updated_by       uuid,
  deleted_at       timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, account_id) references accounts (tenant_id, id),
  foreign key (tenant_id, team_id) references teams (tenant_id, id)
);
create index contacts_owner on contacts (tenant_id, owner_id);
create index contacts_team on contacts (tenant_id, team_id);
create index contacts_account on contacts (tenant_id, account_id) where account_id is not null;
create index contacts_email on contacts (tenant_id, lower(email)) where email is not null;
create unique index contacts_external on contacts (tenant_id, source, external_id) where external_id is not null;

alter table contacts enable row level security;
alter table contacts force row level security;
create policy contacts_read on contacts for select to terr_app
  using (tenant_id = app.tenant_id() and app.can_read('contact', id, owner_id, team_id));
create policy contacts_insert on contacts for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.can_create('contact', owner_id, team_id));
create policy contacts_update on contacts for update to terr_app
  using (tenant_id = app.tenant_id() and app.can_edit('contact', id, owner_id, team_id))
  with check (tenant_id = app.tenant_id() and app.can_edit('contact', id, owner_id, team_id));
grant select, insert, update on contacts to terr_app;

-- Contacts at several companies (D14). Visible when the contact is visible; changed by whoever may edit the contact
-- (and can see the account). At most one primary company per contact.
create table account_contacts (
  tenant_id   uuid not null references tenants(id),
  account_id  uuid not null,
  contact_id  uuid not null,
  role        text,
  is_primary  boolean not null default false,
  started_at  date,
  ended_at    date check (ended_at is null or started_at is null or ended_at >= started_at),
  created_at  timestamptz not null default now(),
  primary key (tenant_id, account_id, contact_id),
  foreign key (tenant_id, account_id) references accounts (tenant_id, id),
  foreign key (tenant_id, contact_id) references contacts (tenant_id, id)
);
create unique index account_contacts_one_primary on account_contacts (tenant_id, contact_id) where is_primary;
create index account_contacts_contact on account_contacts (tenant_id, contact_id);

alter table account_contacts enable row level security;
alter table account_contacts force row level security;
create policy account_contacts_read on account_contacts for select to terr_app using (
  tenant_id = app.tenant_id()
  and exists (select 1 from contacts c where c.tenant_id = account_contacts.tenant_id and c.id = account_contacts.contact_id));
create policy account_contacts_write on account_contacts for all to terr_app
  using (
    tenant_id = app.tenant_id()
    and exists (select 1 from contacts c where c.tenant_id = account_contacts.tenant_id and c.id = account_contacts.contact_id
                  and app.can_edit('contact', c.id, c.owner_id, c.team_id)))
  with check (
    tenant_id = app.tenant_id()
    and exists (select 1 from contacts c where c.tenant_id = account_contacts.tenant_id and c.id = account_contacts.contact_id
                  and app.can_edit('contact', c.id, c.owner_id, c.team_id))
    and exists (select 1 from accounts a where a.tenant_id = account_contacts.tenant_id and a.id = account_contacts.account_id));
grant select, insert, update, delete on account_contacts to terr_app;

-- contacts can now be shared (0006 helpers).
create or replace function app.record_table(obj text) returns text
  language sql immutable as $$
  select case obj when 'account' then 'accounts' when 'contact' then 'contacts' end
$$;
