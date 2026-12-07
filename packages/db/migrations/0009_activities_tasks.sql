-- 0009 activities + tasks (docs/domain-model.md §4.5, §4.6; D16): timeline entries (note / call / meeting) and tasks,
-- each linkable to several records (accounts, contacts, deals). Visible to whoever can see ANY linked record
-- (besides the usual owner / scope rules); editable only under the item's own owner / scope rules.
-- Link rows are visible when their record is visible, so the policies never read each other (no recursion).

-- Is a record of this object visible to the caller (RLS of its own table) and not soft-deleted?
create or replace function app.record_visible(obj text, rid uuid) returns boolean
  language plpgsql stable as $$
declare
  tbl text := app.record_table(obj);
  ok boolean;
begin
  if tbl is null then
    return false;
  end if;
  execute format('select exists (select 1 from %I where tenant_id = app.tenant_id() and id = $1 and deleted_at is null)', tbl)
    into ok using rid;
  return ok;
end
$$;

create table activities (
  tenant_id         uuid not null references tenants(id),
  id                uuid not null,
  type              text not null check (type in ('note', 'call', 'meeting')),   -- D16
  status            text not null default 'done' check (status in ('done', 'draft')),
  subject           text,
  body              text,                                 -- Markdown-lite, rendered as text, never as HTML
  occurred_at       timestamptz not null default now(),
  duration_minutes  integer check (duration_minutes >= 0),
  direction         text check (direction in ('inbound', 'outbound')),
  outcome           text,
  language          text check (language ~ '^[a-z]{2,3}(-[A-Z]{2})?$'),
  owner_id          uuid not null,                        -- the author
  team_id           uuid,
  custom            jsonb not null default '{}',
  version           integer not null default 1,
  external_id       text,
  source            text,
  created_at        timestamptz not null default now(),
  created_by        uuid,
  updated_at        timestamptz not null default now(),
  updated_by        uuid,
  deleted_at        timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, team_id) references teams (tenant_id, id),
  check (direction is null or type = 'call'),
  check (subject is not null or body is not null)
);
create index activities_owner on activities (tenant_id, owner_id);
create index activities_occurred on activities (tenant_id, occurred_at desc);
create unique index activities_external on activities (tenant_id, source, external_id) where external_id is not null;

create table tasks (
  tenant_id     uuid not null references tenants(id),
  id            uuid not null,
  subject       text not null check (length(trim(subject)) > 0),
  description   text,
  due_date      date,
  due_time      time,
  priority      text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  status        text not null default 'open' check (status in ('open', 'in_progress', 'done', 'cancelled')),
  completed_at  timestamptz,
  assignee_id   uuid,
  owner_id      uuid not null,
  team_id       uuid,
  custom        jsonb not null default '{}',
  version       integer not null default 1,
  external_id   text,
  source        text,
  created_at    timestamptz not null default now(),
  created_by    uuid,
  updated_at    timestamptz not null default now(),
  updated_by    uuid,
  deleted_at    timestamptz,
  primary key (tenant_id, id),
  foreign key (tenant_id, team_id) references teams (tenant_id, id),
  check (due_time is null or due_date is not null),
  check ((status = 'done') = (completed_at is not null))
);
create index tasks_owner on tasks (tenant_id, owner_id);
create index tasks_assignee on tasks (tenant_id, assignee_id, status) where deleted_at is null;
create unique index tasks_external on tasks (tenant_id, source, external_id) where external_id is not null;

create table activity_links (
  tenant_id    uuid not null references tenants(id),
  activity_id  uuid not null,
  object_type  text not null check (object_type in ('account', 'contact', 'deal')),
  record_id    uuid not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, activity_id, object_type, record_id),
  foreign key (tenant_id, activity_id) references activities (tenant_id, id)
);
create index activity_links_record on activity_links (tenant_id, object_type, record_id);

create table task_links (
  tenant_id    uuid not null references tenants(id),
  task_id      uuid not null,
  object_type  text not null check (object_type in ('account', 'contact', 'deal')),
  record_id    uuid not null,
  created_at   timestamptz not null default now(),
  primary key (tenant_id, task_id, object_type, record_id),
  foreign key (tenant_id, task_id) references tasks (tenant_id, id)
);
create index task_links_record on task_links (tenant_id, object_type, record_id);

-- RLS ------------------------------------------------------------------------------------------------------
alter table activity_links enable row level security;
alter table activity_links force row level security;
create policy activity_links_read on activity_links for select to terr_app
  using (tenant_id = app.tenant_id() and app.record_visible(object_type, record_id));

alter table task_links enable row level security;
alter table task_links force row level security;
create policy task_links_read on task_links for select to terr_app
  using (tenant_id = app.tenant_id() and app.record_visible(object_type, record_id));

alter table activities enable row level security;
alter table activities force row level security;
create policy activities_read on activities for select to terr_app using (
  tenant_id = app.tenant_id() and (
       app.can_read('activity', id, owner_id, team_id)
    or (app.perm_rank('activity', 'read') > 0
        and exists (select 1 from activity_links l where l.tenant_id = activities.tenant_id and l.activity_id = activities.id))));
create policy activities_insert on activities for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.can_create('activity', owner_id, team_id));
create policy activities_update on activities for update to terr_app
  using (tenant_id = app.tenant_id() and app.can_edit('activity', id, owner_id, team_id))
  with check (tenant_id = app.tenant_id() and app.can_edit('activity', id, owner_id, team_id));
grant select, insert, update on activities to terr_app;

alter table tasks enable row level security;
alter table tasks force row level security;
create policy tasks_read on tasks for select to terr_app using (
  tenant_id = app.tenant_id() and (
       app.can_read('task', id, owner_id, team_id)
    or (app.perm_rank('task', 'read') > 0
        and (assignee_id = app.user_id()
          or exists (select 1 from task_links l where l.tenant_id = tasks.tenant_id and l.task_id = tasks.id)))));
create policy tasks_insert on tasks for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.can_create('task', owner_id, team_id));
-- The assignee may work the task (status, completion) as well as the owner / scope.
create policy tasks_update on tasks for update to terr_app
  using (tenant_id = app.tenant_id() and (app.can_edit('task', id, owner_id, team_id)
                                          or (app.perm_rank('task', 'update') > 0 and assignee_id = app.user_id())))
  with check (tenant_id = app.tenant_id() and (app.can_edit('task', id, owner_id, team_id)
                                               or (app.perm_rank('task', 'update') > 0 and assignee_id = app.user_id())));
grant select, insert, update on tasks to terr_app;

-- Link writes: whoever may edit the item (or its owner, who may create such items: e.g. Omy's drafts), onto a
-- record they can see. Removing links needs edit access.
-- Separate insert / delete policies (not FOR ALL): a SELECT policy here that read activities would recurse.
create policy activity_links_insert on activity_links for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.record_visible(object_type, record_id)
              and exists (select 1 from activities a where a.tenant_id = activity_links.tenant_id and a.id = activity_links.activity_id
                            and (app.can_edit('activity', a.id, a.owner_id, a.team_id)
                                 or (app.perm_rank('activity', 'create') > 0 and a.owner_id = app.user_id()))));
create policy activity_links_delete on activity_links for delete to terr_app
  using (tenant_id = app.tenant_id()
         and exists (select 1 from activities a where a.tenant_id = activity_links.tenant_id and a.id = activity_links.activity_id
                       and app.can_edit('activity', a.id, a.owner_id, a.team_id)));
grant select, insert, delete on activity_links to terr_app;

-- Separate insert / delete policies (not FOR ALL): a SELECT policy here that read tasks would recurse.
create policy task_links_insert on task_links for insert to terr_app
  with check (tenant_id = app.tenant_id() and app.record_visible(object_type, record_id)
              and exists (select 1 from tasks t where t.tenant_id = task_links.tenant_id and t.id = task_links.task_id
                            and (app.can_edit('task', t.id, t.owner_id, t.team_id)
                                 or (app.perm_rank('task', 'create') > 0 and t.owner_id = app.user_id()))));
create policy task_links_delete on task_links for delete to terr_app
  using (tenant_id = app.tenant_id()
         and exists (select 1 from tasks t where t.tenant_id = task_links.tenant_id and t.id = task_links.task_id
                       and app.can_edit('task', t.id, t.owner_id, t.team_id)));
grant select, insert, delete on task_links to terr_app;
