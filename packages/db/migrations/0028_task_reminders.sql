alter table tasks add column remind_at timestamptz;
create index task_reminders_due on tasks(remind_at) where remind_at is not null and deleted_at is null and status in ('open','in_progress');

-- No copied subject or body. Reads join to the live task through its normal policies.
create table task_notifications (
  tenant_id uuid not null references tenants(id),
  id uuid not null default gen_random_uuid(),
  task_id uuid not null,
  recipient_id uuid not null,
  remind_at timestamptz not null,
  read_at timestamptz,
  primary key (tenant_id,id),
  foreign key (tenant_id,task_id) references tasks(tenant_id,id) on delete cascade,
  foreign key (tenant_id,recipient_id) references memberships(tenant_id,user_id) on delete cascade,
  unique (tenant_id,task_id,recipient_id,remind_at)
);
alter table task_notifications enable row level security;
alter table task_notifications force row level security;
create policy recipient on task_notifications to terr_app
  using (tenant_id=app.tenant_id() and recipient_id=app.user_id())
  with check (tenant_id=app.tenant_id() and recipient_id=app.user_id());
grant select, update(read_at) on task_notifications to terr_app;

-- Worker-only, bounded and idempotent. Return a count, never cross-tenant record content.
create function app.enqueue_task_reminders() returns bigint
language sql security definer set search_path = pg_catalog as $$
  with inserted as (
    insert into public.task_notifications(tenant_id,task_id,recipient_id,remind_at)
    select t.tenant_id,t.id,coalesce(t.assignee_id,t.owner_id),t.remind_at
    from public.tasks t
    join public.tenants w on w.id=t.tenant_id and w.status='active'
    join public.memberships m on m.tenant_id=t.tenant_id and m.user_id=coalesce(t.assignee_id,t.owner_id)
    where t.deleted_at is null and t.status in ('open','in_progress') and t.remind_at<=now()
      and not exists (select 1 from public.task_notifications n where n.tenant_id=t.tenant_id and n.task_id=t.id
        and n.recipient_id=m.user_id and n.remind_at=t.remind_at)
    order by t.remind_at,t.id limit 200 on conflict do nothing returning 1
  ) select count(*) from inserted
$$;
revoke all on function app.enqueue_task_reminders() from public;
grant execute on function app.enqueue_task_reminders() to terr_system;
