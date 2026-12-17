-- 0030 Named, private list views. There is deliberately no tenant-wide read policy.
create table saved_views (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  user_id uuid not null,
  object_type text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  name text not null check (length(name) between 1 and 100),
  criteria jsonb not null check (jsonb_typeof(criteria)='object'),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  foreign key (tenant_id,user_id) references memberships(tenant_id,user_id) on delete cascade
);
create unique index saved_views_name on saved_views (tenant_id,user_id,object_type,lower(name));
alter table saved_views enable row level security;
alter table saved_views force row level security;
create policy personal_views on saved_views to terr_app
  using (tenant_id=app.tenant_id() and user_id=app.user_id() and app.actor_type()='user' and app.perm_rank(object_type,'read')>0)
  with check (tenant_id=app.tenant_id() and user_id=app.user_id() and app.actor_type()='user' and app.perm_rank(object_type,'read')>0);
grant select,insert,update,delete on saved_views to terr_app;
