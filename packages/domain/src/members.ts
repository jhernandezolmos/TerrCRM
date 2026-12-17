/**
 * Members of a tenant (D12, D5 §2.1): tenant admins list, invite, change the role of and remove people. People only
 * (`humanOnly`), never over MCP or by Omy. A tenant always keeps an owner, and only an owner makes or unmakes one.
 * Invites go through the deployment's auth service: a new person gets a one-time link (returned once, never audited
 * or logged); an existing account gets the membership and sees the tenant at their next sign-in.
 */
import { AGENT_ROLE_NAMES, defineCommand, TerrError, type ActorContext, type CommandDefinition, type Queryable } from "@terr/core";
import { z } from "zod";
import { mapDbError } from "./records.js";

async function assertRole(db: Queryable, role: string): Promise<void> {
  if (AGENT_ROLE_NAMES.includes(role)) throw new TerrError("validation_failed", "agent roles are for agents, not people");
  const { rows } = await db.query("select 1 from permission_sets where api_name = $1 and kind = 'role'", [role]);
  if (rows.length === 0) throw new TerrError("validation_failed", `no role ${role}`);
}
async function assertTeams(db: Queryable, teamIds: string[]): Promise<void> {
  if (teamIds.length === 0) return;
  const { rows } = await db.query<{ n: number }>("select count(*)::int as n from teams where id = any($1)", [teamIds]);
  if (rows[0]!.n !== new Set(teamIds).size) throw new TerrError("validation_failed", "unknown team");
}
function assertOwnerChange(actor: ActorContext, from: string | undefined, to: string | undefined): void {
  if ((from === "owner" || to === "owner") && actor.role !== "owner") throw new TerrError("forbidden", "only an owner makes or removes an owner");
}
async function currentRole(db: Queryable, userId: string): Promise<string> {
  const { rows } = await db.query<{ role: string }>("select role from memberships where user_id = $1 for update", [userId]);
  if (!rows[0]) throw new TerrError("not_found", "not a member of this tenant");
  return rows[0].role;
}
async function assertNotLastOwner(db: Queryable, userId: string): Promise<void> {
  const { rows } = await db.query<{ n: number }>("select count(*)::int as n from memberships where role = 'owner' and user_id <> $1", [userId]);
  if (rows[0]!.n === 0) throw new TerrError("conflict", "a tenant always keeps at least one owner");
}

export function memberCommands(): CommandDefinition[] {
  const list = defineCommand({
    name: "member.list",
    objectType: "tenant",
    kind: "read",
    rbacAction: "admin",
    humanOnly: true,
    defaultPolicy: "auto",
    input: z.object({}).strict(),
    handler: async ({ db }) => ({
      roles: (await db.query<{api_name:string}>("select api_name from permission_sets where kind = 'role' order by api_name"))
        .rows.map(r=>r.api_name).filter(role=>!AGENT_ROLE_NAMES.includes(role)),
      items: (
        await db.query(
          `select m.user_id, u.display_name, u.email, m.role, m.team_ids, m.created_at
             from memberships m join users u on u.id = m.user_id order by lower(u.display_name), m.user_id`,
        )
      ).rows,
    }),
  });

  const invite = defineCommand({
    name: "member.invite",
    objectType: "tenant",
    kind: "create",
    rbacAction: "admin",
    humanOnly: true,
    defaultPolicy: "auto",
    input: z
      .object({
        email: z.email().max(320),
        display_name: z.string().trim().min(1).max(200),
        role: z.string().regex(/^[a-z][a-z0-9_]*$/),
        team_ids: z.array(z.uuid()).max(20).default([]),
      })
      .strict(),
    // The token is returned to the admin once; the audit log keeps who was added, as what.
    auditInput: (i: { role: string; team_ids: string[] }) => ({ role: i.role, team_ids: i.team_ids }),
    auditResult: (r: { user_id: string; created: boolean }) => ({ user_id: r.user_id, created: r.created }),
    event: "member.invited",
    eventPayload: (r: { user_id: string; created: boolean }) => ({ user_id: r.user_id, created: r.created }),
    handler: async ({ actor, db, services }, i) => {
      if (!services?.inviteUser) throw new TerrError("validation_failed", "inviting people is not available in this deployment");
      await assertRole(db, i.role);
      await assertTeams(db, i.team_ids);
      assertOwnerChange(actor, undefined, i.role);
      if (!actor.userId) throw new TerrError("forbidden", "people only");
      const added = await services.inviteUser(i.email, i.display_name, actor.userId);
      try {
        const { rows } = await db.query(
          "insert into memberships (tenant_id, user_id, role, team_ids) values (app.tenant_id(), $1, $2, $3) on conflict do nothing returning user_id",
          [added.userId, i.role, i.team_ids],
        );
        if (rows.length === 0) throw new TerrError("conflict", "already a member of this tenant");
      } catch (err) {
        mapDbError(err, "member");
      }
      return {
        user_id: added.userId,
        created: added.created,
        ...(added.token ? { invite_token: added.token, expires_at: added.expiresAt } : {}),
      };
    },
  });

  const setRole = defineCommand({
    name: "member.set_role",
    objectType: "tenant",
    kind: "update",
    rbacAction: "admin",
    humanOnly: true,
    defaultPolicy: "auto",
    input: z
      .object({ user_id: z.uuid(), role: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(), team_ids: z.array(z.uuid()).max(20).optional(), previous_team_ids: z.array(z.uuid()).max(20).optional() })
      .strict()
      .refine((v) => v.role !== undefined || v.team_ids !== undefined, "nothing to change"),
    event: "member.changed",
    handler: async ({ actor, db }, i) => {
      const from = await currentRole(db, i.user_id);
      if (i.role !== undefined && i.role !== from) {
        await assertRole(db, i.role);
        assertOwnerChange(actor, from, i.role);
        if (from === "owner") await assertNotLastOwner(db, i.user_id);
      }
      if (i.previous_team_ids) {
        const { rows } = await db.query("select 1 from memberships where user_id=$1 and team_ids=$2::uuid[]", [i.user_id, i.previous_team_ids]);
        if (!rows[0]) throw new TerrError("conflict", "team membership changed");
      }
      if (i.team_ids) await assertTeams(db, i.team_ids);
      const { rows } = await db.query(
        `update memberships set role = coalesce($2, role), team_ids = coalesce($3, team_ids) where user_id = $1 returning user_id, role, team_ids`,
        [i.user_id, i.role ?? null, i.team_ids ?? null],
      );
      return rows[0];
    },
  });

  const remove = defineCommand({
    name: "member.remove",
    objectType: "tenant",
    kind: "delete",
    rbacAction: "admin",
    humanOnly: true,
    defaultPolicy: "auto",
    input: z.object({ user_id: z.uuid() }).strict(),
    event: "member.removed",
    // Their records keep their owner id; an admin reassigns them (records stay visible to admins, scope all).
    handler: async ({ actor, db }, i) => {
      const from = await currentRole(db, i.user_id);
      assertOwnerChange(actor, from, undefined);
      if (from === "owner") await assertNotLastOwner(db, i.user_id);
      await db.query("delete from user_permission_sets where user_id = $1", [i.user_id]);
      await db.query("delete from memberships where user_id = $1", [i.user_id]);
      return { user_id: i.user_id, removed: true };
    },
  });

  return [list, invite, setRole, remove];
}
