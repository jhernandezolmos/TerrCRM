import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_ROLE_NAMES,
  can,
  CommandRegistry,
  connectionLimit,
  narrowAiPolicy,
  DEFAULT_ROLES,
  defineCommand,
  executeCommand,
  fieldAccess,
  filterFields,
  mergeFieldAccess,
  RBAC_ACTIONS,
  RBAC_SCOPES,
  type CommandPorts,
  type FieldAccess,
  type Permission,
} from "../src/index.js";
import { actor } from "./helpers.js";

describe("object permissions (D5 §2.2)", () => {
  it("returns the widest scope, and * covers every object", () => {
    const a = actor({}, ["deal:read:own", "deal:read:team", "*:read:all", "deal:update:own"]);
    expect(can(a, "deal", "read")).toBe("all");
    expect(can(a, "contact", "read")).toBe("all");
    expect(can(a, "deal", "update")).toBe("own");
    expect(can(a, "deal", "share")).toBeNull();
  });

  it("caps an AI caller at the intersection with its limit", () => {
    const a = actor({ actorType: "agent", limit: new Set<Permission>(["*:read:team", "activity:create:own"]) }, [
      "*:read:all",
      "*:update:all",
      "activity:create:all",
    ]);
    expect(can(a, "deal", "read")).toBe("team"); // user all, limit team
    expect(can(a, "deal", "update")).toBeNull(); // limit grants no update
    expect(can(a, "activity", "create")).toBe("own");
    const weakUser = actor({ actorType: "agent", limit: new Set<Permission>(["*:read:all"]) }, ["deal:read:own"]);
    expect(can(weakUser, "deal", "read")).toBe("own"); // never more than the user
  });
});

describe("field rules (D5 §2.5)", () => {
  const rules = (entries: [string, FieldAccess][]) => new Map(entries);

  it("most permissive wins", () => {
    expect(mergeFieldAccess("read", "edit")).toBe("edit");
    expect(mergeFieldAccess("edit", "hidden")).toBe("edit");
    expect(mergeFieldAccess(undefined, "hidden")).toBe("hidden");
  });

  it("defaults: normal fields editable, restricted hidden except for tenant admins", () => {
    const rep = actor({}, ["deal:update:own"]);
    const admin = actor({}, ["*:admin:all"]);
    expect(fieldAccess(rep, "contact", "email")).toBe("edit");
    expect(fieldAccess(rep, "contact", "iban", "restricted")).toBe("hidden");
    expect(fieldAccess(admin, "contact", "iban", "restricted")).toBe("edit");
  });

  it("explicit rules apply, but AI channels never see restricted fields, even as owner", () => {
    const owner = actor({ fieldRules: rules([["contact.iban", "edit"]]) }, ["*:admin:all"]);
    expect(fieldAccess(owner, "contact", "iban", "restricted")).toBe("edit");
    const ownerViaMcp = { ...owner, actorType: "oauth_client" as const };
    expect(fieldAccess(ownerViaMcp, "contact", "iban", "restricted")).toBe("hidden");
    const rep = actor({ fieldRules: rules([["deal.amount", "read"]]) });
    expect(fieldAccess(rep, "deal", "amount")).toBe("read");
  });

  it("the external channel follows the tenant's AI policy; people in the UI do not (D31)", () => {
    const aiPolicy = { objects: new Map([["deal", "read"] as const, ["contract", "none"] as const]), blockedFields: new Set(["contact.phone"]), personalData: false };
    const person = actor({ aiPolicy }, ["*:read:all", "*:update:all"]);
    const omy = { ...person, actorType: "agent" as const };
    const token = { ...person, actorType: "api_token" as const };
    // Objects: allowed by default; `read` keeps reads only; `none` nothing.
    expect(can(omy, "account", "update")).toBe("all");
    expect(can(omy, "deal", "read")).toBe("all");
    expect(can(omy, "deal", "update")).toBeNull();
    expect(can(token, "contract", "read")).toBeNull();
    expect(can(person, "contract", "read")).toBe("all");
    // Fields: blocked ones and personal data (unless opted in) are hidden; restricted always.
    expect(fieldAccess(omy, "contact", "phone")).toBe("hidden");
    expect(fieldAccess(omy, "contact", "birthday", "personal")).toBe("hidden");
    expect(fieldAccess({ ...omy, aiPolicy: { ...aiPolicy, personalData: true } }, "contact", "birthday", "personal")).toBe("edit");
    expect(fieldAccess(token, "contact", "iban", "restricted")).toBe("hidden");
    expect(fieldAccess(person, "contact", "phone")).toBe("edit");
    expect(fieldAccess(person, "contact", "birthday", "personal")).toBe("edit");
  });

  it("filterFields drops hidden fields", () => {
    const rep = actor({ fieldRules: rules([["contact.birthday", "hidden"]]) });
    expect(filterFields(rep, "contact", { name: "Ana", birthday: "1990-01-01", iban: "DE.." }, { iban: "restricted" })).toEqual({ name: "Ana" });
  });

  it("the command layer refuses writes to non-edit fields, before any proposal", async () => {
    const cmd = defineCommand({
      name: "deal.update",
      objectType: "deal",
      kind: "update",
      rbacAction: "update",
      input: z.object({ amount: z.number().optional(), name: z.string().optional() }),
      defaultPolicy: "auto",
      touchedFields: (i) => Object.keys(i),
      handler: async (_c, i) => i,
    });
    const ports: CommandPorts = {
      db: { query: async () => ({ rows: [] }) },
      resolvePolicy: async () => "auto",
      readFields: async () => ({}),
      createProposal: async () => ({ proposalId: "p" }),
      appendAudit: async () => {},
      emitEvent: async () => {},
      fieldSensitivities: async () => ({ margin: "restricted" }),
    };
    const reg = new CommandRegistry().register(cmd);
    const rep = actor({ fieldRules: rules([["deal.amount", "read"]]) }, ["deal:update:own"]);
    await expect(executeCommand(reg, ports, rep, "deal.update", { amount: 5 })).rejects.toMatchObject({ code: "forbidden", details: ["amount"] });
    await expect(executeCommand(reg, ports, rep, "deal.update", { name: "x" })).resolves.toMatchObject({ status: "executed" });
  });
});

describe("default roles", () => {
  it("are well-formed permissions", () => {
    for (const role of DEFAULT_ROLES) {
      for (const p of role.permissions) {
        const [object, action, scope] = p.split(":");
        expect(object).toMatch(/^(\*|[a-z][a-z0-9_]*)$/);
        expect(RBAC_ACTIONS).toContain(action);
        expect(RBAC_SCOPES).toContain(scope);
      }
      expect(new Set(role.permissions).size).toBe(role.permissions.length);
    }
  });

  it("include owner and the agent roles; agent roles never delete, share, approve, export or administer", () => {
    expect(DEFAULT_ROLES.map((r) => r.apiName)).toEqual(
      expect.arrayContaining(["owner", "admin", "sales_manager", "sales_rep", "read_only", "agent_researcher", "agent_drafter", "agent_page_builder"]),
    );
    for (const name of AGENT_ROLE_NAMES) {
      const role = DEFAULT_ROLES.find((r) => r.apiName === name)!;
      for (const p of role.permissions) expect(p).not.toMatch(/:(delete|share|approve|export|admin):/);
    }
  });
});

describe("connection profiles (D35)", () => {
  it("turn a connection into a permission limit", () => {
    expect(connectionLimit({ profile: "read", objects: null, recordScope: "own" })).toEqual(["*:read:own", "schema:read:all", "pipeline:read:all"]);
    expect(connectionLimit({ profile: "write-propose", objects: { deal: "propose", account: "read" }, recordScope: "team" })).toEqual([
      "schema:read:all",
      "pipeline:read:all",
      "deal:read:team",
      "deal:create:team",
      "deal:update:team",
      "account:read:team",
    ]);
  });

  it("narrow the tenant's AI policy, never widen it", () => {
    const tenant = { objects: new Map([["deal", "read"] as const, ["contract", "none"] as const]), blockedFields: new Set(["account.website"]), personalData: false };
    const listed = narrowAiPolicy(tenant, { profile: "write-propose", objects: { deal: "propose", account: "propose", contract: "read" }, recordScope: "all" });
    expect(listed.objects.get("deal")).toBe("read"); // the tenant says read
    expect(listed.objects.get("account")).toBe("propose");
    expect(listed.objects.get("contract")).toBe("none");
    expect(listed.defaultAccess).toBe("none"); // unlisted objects
    expect(listed.blockedFields.has("account.website")).toBe(true);
    const readOnly = narrowAiPolicy(tenant, { profile: "read", objects: null, recordScope: "own" });
    expect(readOnly.defaultAccess).toBe("read");
    expect(readOnly.recordScope).toBe("own");
    const omy = { ...actor({ aiPolicy: listed }, ["*:read:all", "*:update:all"]), actorType: "oauth_client" as const };
    expect(can(omy, "account", "update")).toBe("all");
    expect(can(omy, "contact", "read")).toBeNull();
    expect(can(omy, "schema", "read")).toBe("all");
  });
});
