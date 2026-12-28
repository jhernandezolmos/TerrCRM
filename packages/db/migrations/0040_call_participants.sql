-- A reservation survives the HTTP request. A meeting URL never does.
-- Only the random invitation id is sent to the provider as metadata.
create table call_participants (
  tenant_id uuid not null references tenants(id),
  id uuid not null unique,
  call_id uuid not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  revision integer not null check (revision>=0),
  platform text not null check (platform in ('meet','zoom','teams')),
  meeting_key bytea,
  bot_id uuid unique,
  provider_at timestamptz,
  state text not null check (state in ('requesting','uncertain','joining','waiting','admitted','denied',
    'capturing','leaving','processing','saved','preserved','empty','too_long','failed')),
  check ((meeting_key is null) = (state in ('saved','preserved','empty','too_long','failed'))),
  primary key (tenant_id,id),
  foreign key (tenant_id,call_id) references call_sessions(tenant_id,id) on delete cascade,
  foreign key (tenant_id,created_by) references memberships(tenant_id,user_id) on delete cascade
);
create unique index call_active_participant on call_participants(tenant_id,call_id) where meeting_key is not null;
create unique index meeting_active_participant on call_participants(tenant_id,meeting_key) where meeting_key is not null;
create index call_participants_recent on call_participants(tenant_id,call_id,created_at desc);
alter table call_participants enable row level security;
alter table call_participants force row level security;
create policy participant_session on call_participants as restrictive to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and not app.external()
  and exists (select 1 from call_sessions c where (c.tenant_id,c.id)=(call_participants.tenant_id,call_participants.call_id))
);
create policy participant_read on call_participants for select to terr_app using (true);
create policy participant_add on call_participants for insert to terr_app with check (
  created_by=app.user_id() and state='requesting' and bot_id is null
  and exists (select 1 from activities a where (a.tenant_id,a.id)=(call_participants.tenant_id,call_participants.call_id)
    and app.can_edit('activity',a.id,a.owner_id,a.team_id))
);
create policy participant_update on call_participants for update to terr_app using (
  exists (select 1 from activities a where (a.tenant_id,a.id)=(call_participants.tenant_id,call_participants.call_id)
    and app.can_edit('activity',a.id,a.owner_id,a.team_id))
);
grant select,insert,update(bot_id,state,provider_at,meeting_key) on call_participants to terr_app;

-- After verifying a provider event, resolve its opaque ticket to the
-- initiating member. The dispatcher has no access to links or speech.
create policy participant_route on call_participants for select to terr_system using (meeting_key is not null);
grant select(id,tenant_id,created_by,bot_id) on call_participants to terr_system;

-- One counter per tenant, independent of erasure of individual calls. Its
-- atomic increment serializes simultaneous invitations at the daily limit.
create table call_bot_usage (
  tenant_id uuid not null references tenants(id),
  id uuid not null check (id=tenant_id),
  period date not null,
  invitations integer not null check (invitations>0),
  primary key (tenant_id,id)
);
alter table call_bot_usage enable row level security;
alter table call_bot_usage force row level security;
create policy participant_budget on call_bot_usage to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and not app.external()
  and app.perm_rank('activity','update')>0
);
grant select,insert,update(period,invitations) on call_bot_usage to terr_app;
