-- 0029 Workspace record page layouts. Field order, labels and panel choices only, never executable code.
create table record_layouts (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  object_type text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  record_type_id uuid,
  sections jsonb not null check (jsonb_typeof(sections)='array'),
  panels text[] not null,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  unique nulls not distinct (tenant_id,object_type,record_type_id),
  foreign key (tenant_id,object_type,record_type_id) references record_types(tenant_id,object_type,id) on delete cascade
);
alter table record_layouts enable row level security;
alter table record_layouts force row level security;
create policy record_layout_read on record_layouts for select to terr_app
  using (tenant_id=app.tenant_id() and app.actor_type()='user' and app.perm_rank(object_type,'read')>0);
create policy record_layout_admin on record_layouts for all to terr_app
  using (tenant_id=app.tenant_id() and app.actor_type()='user' and app.perm_rank('schema','admin')=3)
  with check (tenant_id=app.tenant_id() and app.actor_type()='user' and app.perm_rank('schema','admin')=3);
grant select,insert,update,delete on record_layouts to terr_app;
