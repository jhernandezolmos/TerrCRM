-- Transcripts have a separate lifecycle. Linking a call to a public record does
-- not share its transcript. A direct activity reader may see the transcript
-- subject to field rules, which are enforced by the human-only commands.
create table call_sessions (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  assistant text check (assistant in ('general','discovery','support')),
  transcript text check (length(transcript) between 1 and 200000),
  revision integer not null default 0 check (revision >= 0),
  version integer not null default 1 check (version > 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id,id),
  foreign key (tenant_id,id) references activities(tenant_id,id) on delete cascade
);
alter table call_sessions enable row level security;
alter table call_sessions force row level security;

-- A restrictive policy is ANDed with every grant, including updates.
create policy call_person on call_sessions as restrictive to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and not app.external()
  and exists (select 1 from activities a where (a.tenant_id,a.id)=(call_sessions.tenant_id,call_sessions.id)
    and a.type in ('call','meeting') and a.status='done' and a.deleted_at is null
    and app.can_read('activity',a.id,a.owner_id,a.team_id))
);
create policy call_read on call_sessions for select to terr_app using (true);
create policy call_write on call_sessions for all to terr_app using (
  exists (select 1 from activities a where (a.tenant_id,a.id)=(call_sessions.tenant_id,call_sessions.id)
    and app.can_edit('activity',a.id,a.owner_id,a.team_id))
);
grant select,insert,update(assistant,transcript,revision,version,updated_at) on call_sessions to terr_app;

-- Keep a reference to the reviewed task, never another copy of the source.
-- The reference only points at a specific turn while the revision matches.
create table call_followups (
  tenant_id uuid not null references tenants(id),
  id uuid not null,
  call_id uuid not null,
  revision integer not null check (revision > 0),
  turn integer not null check (turn >= 0),
  primary key (tenant_id,id),
  foreign key (tenant_id,call_id) references call_sessions(tenant_id,id) on delete cascade,
  foreign key (tenant_id,id) references tasks(tenant_id,id) on delete cascade
);
create index call_followups_call on call_followups(tenant_id,call_id);
alter table call_followups enable row level security;
alter table call_followups force row level security;
create policy followup_person on call_followups as restrictive to terr_app using (
  tenant_id=app.tenant_id() and app.actor_type()='user' and not app.external()
  and exists (select 1 from call_sessions c where (c.tenant_id,c.id)=(call_followups.tenant_id,call_followups.call_id))
  and exists (select 1 from tasks t where (t.tenant_id,t.id)=(call_followups.tenant_id,call_followups.id) and t.deleted_at is null)
);
create policy followup_read on call_followups for select to terr_app using (true);
create policy followup_insert on call_followups for insert to terr_app with check (
  exists (select 1 from activities a where (a.tenant_id,a.id)=(call_followups.tenant_id,call_followups.call_id)
    and app.can_edit('activity',a.id,a.owner_id,a.team_id))
  and exists (select 1 from tasks t where (t.tenant_id,t.id)=(call_followups.tenant_id,call_followups.id)
    and t.created_by=app.user_id())
);
grant select,insert on call_followups to terr_app;
