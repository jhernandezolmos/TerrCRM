-- 0024 Schema proposals by agents (C6, D21): MCP tokens and OAuth connections may carry the `admin-propose`
-- profile (write-propose plus proposing objects, fields and record types). Applying them stays with a person who
-- holds schema:admin (command layer); nothing here grants schema changes.
alter table mcp_tokens drop constraint mcp_tokens_profile_check;
alter table mcp_tokens add constraint mcp_tokens_profile_check check (profile in ('read', 'write-propose', 'admin-propose'));
alter table oauth_grants drop constraint oauth_grants_profile_check;
alter table oauth_grants add constraint oauth_grants_profile_check check (profile in ('read', 'write-propose', 'admin-propose'));

-- The `propose` action (only meaningful as schema:propose:all): permission sets may grant it.
alter table permission_set_items drop constraint permission_set_items_action_check;
alter table permission_set_items add constraint permission_set_items_action_check
  check (action in ('read', 'create', 'update', 'delete', 'share', 'approve', 'export', 'admin', 'propose'));
