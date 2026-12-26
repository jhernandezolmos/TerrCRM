-- 0044 Apps (D49). An app is a Pages item that opens on its own screen. Business users submit any item for review,
-- and an approver publishes it or sends it back.
alter table pages drop constraint pages_kind_check;
alter table pages add constraint pages_kind_check check (kind in ('page','app','widget','action'));
alter table pages
  add column audience text not null default 'people' check (audience in ('people','everyone')),
  add column submitted integer check (submitted > 0),
  add column submitted_at timestamptz,
  add column review_note text check (length(review_note) between 1 and 500);
grant update(audience,submitted,submitted_at,review_note) on pages to terr_app;

-- "Everyone" is every member who can read Pages. Drafts stay with the owner and page administrators.
drop policy pages_read on pages;
create policy pages_read on pages for select to terr_app using (
  tenant_id=app.tenant_id() and app.perm_rank('page','read')>0 and
  (app.page_manager(owner_id) or (status='published' and deleted_at is null
    and ((audience='everyone' and app.actor_type()='user') or app.has_share('page',id,'read'))))
);
create or replace function app.page_guard() returns trigger language plpgsql as $$
begin
  if (new.live,new.released,new.status) is distinct from (old.live,old.released,old.status)
     and app.page_can(old.owner_id,'approve') is not true then
    raise exception 'page approval required' using errcode='42501';
  end if;
  if new.audience<>old.audience and (app.page_can(old.owner_id,'approve') and app.page_can(old.owner_id,'share')) is not true then
    raise exception 'page approval required' using errcode='42501';
  end if;
  -- The owner may clear a reviewer's note by submitting again, never write one.
  if new.review_note is distinct from old.review_note and new.review_note is not null
     and app.page_can(old.owner_id,'approve') is not true then
    raise exception 'page approval required' using errcode='42501';
  end if;
  if new.submitted is not null and new.submitted is distinct from old.submitted
     and (new.submitted<>new.latest or app.actor_type()<>'user') then
    raise exception 'only a person can submit the latest version' using errcode='42501';
  end if;
  if new.deleted_at is distinct from old.deleted_at and app.page_can(old.owner_id,'delete') is not true then
    raise exception 'page deletion denied' using errcode='42501';
  end if;
  if new.latest<>old.latest and app.can_edit('page',old.id,old.owner_id,old.team_id) is not true then
    raise exception 'page edit denied' using errcode='42501';
  end if;
  return new;
end $$;
