-- 0041 Private presentation templates. They hold layout, text and field names, never record values.
-- 0039 and 0040 belong to the call assistant branch.
create table presentation_templates (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  user_id uuid not null,
  object_type text not null check (object_type ~ '^[a-z][a-z0-9_]*$'),
  name text not null check (length(name) between 1 and 100),
  deck jsonb not null check (jsonb_typeof(deck)='object'),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  foreign key (tenant_id,user_id) references memberships(tenant_id,user_id) on delete cascade
);
create unique index presentation_templates_name on presentation_templates (tenant_id,user_id,object_type,lower(name));
alter table presentation_templates enable row level security;
alter table presentation_templates force row level security;
create policy personal_presentation_templates on presentation_templates to terr_app
  using (tenant_id=app.tenant_id() and user_id=app.user_id() and app.actor_type()='user' and not app.external() and app.perm_rank(object_type,'read')>0)
  with check (tenant_id=app.tenant_id() and user_id=app.user_id() and app.actor_type()='user' and not app.external() and app.perm_rank(object_type,'read')>0);
grant select,insert,update,delete on presentation_templates to terr_app;
