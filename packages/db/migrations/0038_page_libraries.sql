-- A private library belongs to one workspace member, like the Home dashboard.
-- It is independent of page storage. Guest scripts have no command to read or change it.
create table page_libraries (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  settings jsonb not null check (jsonb_typeof(settings)='object'),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  foreign key (tenant_id,id) references memberships(tenant_id,user_id) on delete cascade
);
alter table page_libraries enable row level security;
alter table page_libraries force row level security;
-- The owner can export and erase preferences after losing Pages access.
create policy personal_page_library on page_libraries to terr_app
  using (tenant_id=app.tenant_id() and id=app.user_id() and app.actor_type()='user' and not app.external())
  with check (tenant_id=app.tenant_id() and id=app.user_id() and app.actor_type()='user' and not app.external()
    and (app.perm_rank('page','read')>0 or settings='{"folders":[],"favorites":[]}'::jsonb));
grant select,insert,update(settings,version,updated_at) on page_libraries to terr_app;
