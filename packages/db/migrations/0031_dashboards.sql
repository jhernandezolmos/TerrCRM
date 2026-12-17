-- One private Home configuration per workspace member. The member id is the dashboard id.
create table dashboards (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  settings jsonb not null check (jsonb_typeof(settings)='object'),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  foreign key (tenant_id,id) references memberships(tenant_id,user_id) on delete cascade
);
alter table dashboards enable row level security;
alter table dashboards force row level security;
create policy personal_dashboard on dashboards to terr_app
  using (tenant_id=app.tenant_id() and id=app.user_id() and app.actor_type()='user' and app.perm_rank('profile','update')>0)
  with check (tenant_id=app.tenant_id() and id=app.user_id() and app.actor_type()='user' and app.perm_rank('profile','update')>0);
grant select,insert,update on dashboards to terr_app;
