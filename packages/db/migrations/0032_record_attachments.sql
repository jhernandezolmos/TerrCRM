-- One parent, no public file URLs. A parent purge (including D26 erasure) removes its files.
create table record_attachments (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  object_type text not null check (object_type ~ '^[a-z][a-z0-9_]{0,62}$' and object_type not in ('task','activity')),
  record_id uuid not null,
  file_name text not null check (length(file_name) between 1 and 200),
  media_type text not null check (media_type in ('application/pdf','image/png','image/jpeg','text/plain')),
  content bytea not null check (octet_length(content) between 1 and 5242880),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  account_ref uuid generated always as (case when object_type='account' then record_id end) stored,
  contact_ref uuid generated always as (case when object_type='contact' then record_id end) stored,
  deal_ref uuid generated always as (case when object_type='deal' then record_id end) stored,
  custom_ref uuid generated always as (case when object_type not in ('account','contact','deal') then record_id end) stored,
  primary key (tenant_id,id),
  foreign key (tenant_id,account_ref) references accounts(tenant_id,id) on delete cascade,
  foreign key (tenant_id,contact_ref) references contacts(tenant_id,id) on delete cascade,
  foreign key (tenant_id,deal_ref) references deals(tenant_id,id) on delete cascade,
  foreign key (tenant_id,custom_ref) references records(tenant_id,id) on delete cascade
);
create index record_attachments_parent on record_attachments(tenant_id,object_type,record_id,created_at desc,id);
alter table record_attachments enable row level security;
alter table record_attachments force row level security;

create policy attachment_read on record_attachments for select to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and app.record_visible(object_type,record_id)
);
create policy attachment_insert on record_attachments for insert to terr_app with check (
  tenant_id=app.tenant_id() and app.actor_type()='user' and uploaded_by=app.user_id()
  and app.record_editable(object_type,record_id)
);
create policy attachment_remove on record_attachments for delete to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user'
  and (uploaded_by=app.user_id() or app.perm_rank(object_type,'admin')>0)
  and app.record_editable(object_type,record_id)
);
grant select,insert,delete on record_attachments to terr_app;
