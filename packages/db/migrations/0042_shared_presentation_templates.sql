-- 0042 Workspace presentation templates. A template without a member belongs to the workspace, so it stays when
-- the person who made it leaves. Everyone who can read the object can use it. Only schema admins change it,
-- like record page layouts (0029).
alter table presentation_templates alter column user_id drop not null;
drop index presentation_templates_name;
create unique index presentation_templates_name on presentation_templates (tenant_id,user_id,object_type,lower(name)) nulls not distinct;
create policy workspace_presentation_templates_read on presentation_templates for select to terr_app
  using (tenant_id=app.tenant_id() and user_id is null and app.actor_type()='user' and not app.external() and app.perm_rank(object_type,'read')>0);
create policy workspace_presentation_templates_admin on presentation_templates for all to terr_app
  using (tenant_id=app.tenant_id() and user_id is null and app.actor_type()='user' and not app.external()
    and app.perm_rank(object_type,'read')>0 and app.perm_rank('schema','admin')=3)
  with check (tenant_id=app.tenant_id() and user_id is null and app.actor_type()='user' and not app.external()
    and app.perm_rank(object_type,'read')>0 and app.perm_rank('schema','admin')=3);
