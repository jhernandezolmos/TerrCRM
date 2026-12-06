-- 0002 command policies: a tenant may TIGHTEN a command's default policy for non-human actors
-- (agents, OAuth clients, API tokens): 'propose' means the write becomes a proposal a human approves.
-- Only 'propose' is storable: a tenant can never loosen a command whose default is 'propose'.
-- command = '*' applies to every write command. Configuration (D11): copied to sandboxes, moved by change sets.

create table command_policies (
  tenant_id  uuid not null references tenants(id),
  command    text not null check (command = '*' or command ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  policy     text not null default 'propose' check (policy = 'propose'),
  created_at timestamptz not null default now(),
  created_by uuid,
  primary key (tenant_id, command)
);
alter table command_policies enable row level security;
alter table command_policies force row level security;
create policy command_policies_tenant on command_policies to terr_app
  using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
grant select, insert, update, delete on command_policies to terr_app;
