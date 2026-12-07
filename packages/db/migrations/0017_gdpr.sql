-- 0017 GDPR (docs/domain-model.md §5, D26): erase a person and keep the audit chain verifiable.
--
-- Audit entries from now on (hash_version 2) chain over a SHA-256 of their data instead of the data itself, so the
-- data can be redacted later while `audit verify` still proves nothing else changed. Version 1 entries (before this
-- migration) still verify as before and cannot be redacted. Redaction is the only update ever allowed on audit_log.
--
-- `app.dsr_erase_contact` deletes a contact and what is only theirs (activities and tasks linked to nobody else),
-- unlinks what is shared, and redacts every audit entry, outbox event, webhook delivery and agent proposal that
-- mentions them or a deleted activity/task. It runs as the owner role, inside the caller's tenant context.

alter table audit_log
  add column hash_version smallint not null default 1 check (hash_version in (1, 2)),
  add column data_sha256  text,
  add column redacted_at  timestamptz,
  alter column data drop not null,
  add constraint audit_log_v2_digest check (hash_version = 1 or data_sha256 is not null),
  add constraint audit_log_redaction check ((data is null) = (redacted_at is not null)),
  add constraint audit_log_v1_not_redacted check (hash_version = 2 or redacted_at is null);

-- The only change ever made to an audit entry: its data removed (v2 only). Everything hashed stays as it was.
create function app.audit_redact_only() returns trigger language plpgsql as $$
begin
  if new.data is not null or new.redacted_at is null or old.hash_version <> 2
     or (new.tenant_id, new.seq, new.at, new.user_id, new.actor_type, new.client_id, new.agent_id, new.proposal_id,
         new.command, new.object_type, new.prev_hash, new.hash, new.hash_version, new.data_sha256)
        is distinct from
        (old.tenant_id, old.seq, old.at, old.user_id, old.actor_type, old.client_id, old.agent_id, old.proposal_id,
         old.command, old.object_type, old.prev_hash, old.hash, old.hash_version, old.data_sha256) then
    raise exception 'audit entries are append-only (only their data may be redacted)' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger audit_redact_only before update on audit_log for each row execute function app.audit_redact_only();
create function app.audit_no_delete() returns trigger language plpgsql as $$
begin
  raise exception 'audit entries are never deleted' using errcode = '42501';
end $$;
create trigger audit_no_delete before delete on audit_log for each row execute function app.audit_no_delete();

-- The owner role works inside the caller's tenant only (app.tenant_id()), and only through the function below.
create policy audit_log_owner_redact on audit_log for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy outbox_owner_redact on outbox for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy webhook_deliveries_owner_redact on webhook_deliveries for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy agent_proposals_owner_redact on agent_proposals for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy activity_links_owner_erase on activity_links for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy task_links_owner_erase on task_links for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy account_contacts_owner_erase on account_contacts for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy deal_contacts_owner_erase on deal_contacts for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy record_shares_owner_erase on record_shares for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy record_links_owner_erase on record_links for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());
create policy embeddings_owner_erase on embeddings for all to terr_owner using (tenant_id = app.tenant_id()) with check (tenant_id = app.tenant_id());

create function app.dsr_erase_contact(cid uuid) returns jsonb
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  t uuid := app.tenant_id();
  acts uuid[];
  tsks uuid[];
  ids text[];
  n jsonb := '{}';
  c integer;
begin
  -- Tenant admins only; the command layer has already checked that the caller is a signed-in person (human-only).
  if t is null or app.perm_rank('contact', 'admin') = 0 then
    raise exception 'not allowed to erase contacts' using errcode = '42501';
  end if;
  if not exists (select 1 from contacts where tenant_id = t and id = cid) then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  -- Activities and tasks linked to this person only are theirs: deleted. Shared ones lose the link.
  select coalesce(array_agg(distinct l.activity_id), '{}') into acts from activity_links l
   where l.tenant_id = t and l.object_type = 'contact' and l.record_id = cid
     and not exists (select 1 from activity_links o where o.tenant_id = t and o.activity_id = l.activity_id
                       and not (o.object_type = 'contact' and o.record_id = cid));
  select coalesce(array_agg(distinct l.task_id), '{}') into tsks from task_links l
   where l.tenant_id = t and l.object_type = 'contact' and l.record_id = cid
     and not exists (select 1 from task_links o where o.tenant_id = t and o.task_id = l.task_id
                       and not (o.object_type = 'contact' and o.record_id = cid));

  delete from activity_links where tenant_id = t and object_type = 'contact' and record_id = cid and not (activity_id = any (acts));
  get diagnostics c = row_count; n := n || jsonb_build_object('activities_unlinked', c);
  delete from task_links where tenant_id = t and object_type = 'contact' and record_id = cid and not (task_id = any (tsks));
  get diagnostics c = row_count; n := n || jsonb_build_object('tasks_unlinked', c);

  delete from activity_links where tenant_id = t and activity_id = any (acts);
  delete from embeddings where tenant_id = t and object_type = 'activity' and record_id = any (acts);
  delete from record_shares where tenant_id = t and object_type = 'activity' and record_id = any (acts);
  delete from activities where tenant_id = t and id = any (acts);
  n := n || jsonb_build_object('activities_deleted', coalesce(array_length(acts, 1), 0));
  delete from task_links where tenant_id = t and task_id = any (tsks);
  delete from record_shares where tenant_id = t and object_type = 'task' and record_id = any (tsks);
  delete from tasks where tenant_id = t and id = any (tsks);
  n := n || jsonb_build_object('tasks_deleted', coalesce(array_length(tsks, 1), 0));

  delete from account_contacts where tenant_id = t and contact_id = cid;
  delete from deal_contacts where tenant_id = t and contact_id = cid;
  delete from record_shares where tenant_id = t and object_type = 'contact' and record_id = cid;
  delete from record_links where tenant_id = t and ((from_object = 'contact' and from_id = cid) or (to_object = 'contact' and to_id = cid));
  delete from contacts where tenant_id = t and id = cid;

  -- Everything that mentions the person or a deleted record keeps its metadata and loses its data.
  ids := array[cid::text] || acts::text[] || tsks::text[];
  update audit_log set data = null, redacted_at = now()
   where tenant_id = t and hash_version = 2 and data is not null
     and exists (select 1 from unnest(ids) i where audit_log.data::text like '%' || i || '%');
  get diagnostics c = row_count; n := n || jsonb_build_object('audit_entries_redacted', c);
  select count(*) into c from audit_log
   where tenant_id = t and hash_version = 1 and exists (select 1 from unnest(ids) i where audit_log.data::text like '%' || i || '%');
  n := n || jsonb_build_object('audit_entries_not_redactable', c);
  update outbox set payload = '{"redacted": true}'
   where tenant_id = t and exists (select 1 from unnest(ids) i where outbox.payload::text like '%' || i || '%');
  update webhook_deliveries set payload = '{"redacted": true}'
   where tenant_id = t and exists (select 1 from unnest(ids) i where webhook_deliveries.payload::text like '%' || i || '%');
  update agent_proposals
     set arguments = '{"redacted": true}', snapshot = '{"redacted": true}', summary = 'redacted (data subject erased)',
         status = case when status = 'pending' then 'expired' else status end
   where tenant_id = t and exists (select 1 from unnest(ids) i
                                    where (agent_proposals.arguments::text || agent_proposals.snapshot::text || coalesce(agent_proposals.target_id::text, '')) like '%' || i || '%');
  get diagnostics c = row_count; n := n || jsonb_build_object('proposals_redacted', c);
  return n;
end $$;
revoke all on function app.dsr_erase_contact(uuid) from public;
grant execute on function app.dsr_erase_contact(uuid) to terr_app;
