import type { Permission } from "./context.js";

/**
 * Default roles seeded into every new tenant (docs/security-model.md §2.1). Their CONTENT is a proposal
 * awaiting Juan's review [new]; tenants change it as configuration (D11). Standard objects: domain-model.md.
 */
export interface RoleDefinition {
  apiName: string;
  label: { en: string; es: string; de: string };
  description: string;
  permissions: readonly Permission[];
}

const STANDARD = ["account", "contact", "deal", "activity", "task"] as const;
const each = (objects: readonly string[], spec: string): Permission[] => objects.map((o) => `${o}:${spec}` as Permission);

/** Every human role may set its own language and time zone (D20); agent roles may not. */
const PROFILE: Permission = "profile:update:own";

export const DEFAULT_ROLES: readonly RoleDefinition[] = [
  {
    apiName: "owner",
    label: { en: "Owner", es: "Propietario", de: "Inhaber" },
    description: "Everything, including administration. A tenant always keeps at least one owner.",
    permissions: ["*:read:all", "*:create:all", "*:update:all", "*:delete:all", "*:share:all", "*:approve:all", "*:export:all", "*:admin:all"],
  },
  {
    apiName: "admin",
    label: { en: "Administrator", es: "Administrador", de: "Administrator" },
    description: "Everything, including administration.",
    permissions: ["*:read:all", "*:create:all", "*:update:all", "*:delete:all", "*:share:all", "*:approve:all", "*:export:all", "*:admin:all"],
  },
  {
    apiName: "sales_manager",
    label: { en: "Sales manager", es: "Responsable de ventas", de: "Vertriebsleitung" },
    description: "Reads everything; changes, shares and approves the team's records.",
    permissions: [
      "*:read:all",
      ...each(STANDARD, "create:team"),
      ...each(STANDARD, "update:team"),
      ...each(STANDARD, "share:team"),
      ...each(STANDARD, "approve:team"),
      ...each(STANDARD, "export:team"),
      "schema:propose:all",
      "page:create:own", "page:update:own",
      PROFILE,
    ],
  },
  {
    apiName: "sales_rep",
    label: { en: "Sales rep", es: "Comercial", de: "Vertrieb" },
    description: "Reads the team's records; changes and shares their own; approves proposals on their own records.",
    permissions: [
      ...each(STANDARD, "read:team"),
      "pipeline:read:all",
      "page:read:own", "page:create:own", "page:update:own",
      "schema:read:all",
      ...each(STANDARD, "create:own"),
      ...each(STANDARD, "update:own"),
      ...each(STANDARD, "share:own"),
      ...each(STANDARD, "approve:own"),
      PROFILE,
    ],
  },
  {
    apiName: "read_only",
    label: { en: "Read only", es: "Solo lectura", de: "Nur lesen" },
    description: "Reads every record; changes nothing.",
    permissions: ["*:read:all", PROFILE],
  },
  {
    apiName: "agent_researcher",
    label: { en: "Agent: researcher", es: "Agente: investigación", de: "Agent: Recherche" },
    description: "Omy limit: reads and writes research notes (as proposals by default).",
    permissions: ["*:read:all", "activity:create:own"],
  },
  {
    apiName: "agent_drafter",
    label: { en: "Agent: drafter", es: "Agente: borradores", de: "Agent: Entwürfe" },
    description: "Omy limit: reads; drafts activities and proposes record updates.",
    permissions: ["*:read:all", "activity:create:own", ...each(["account", "contact", "deal", "task"], "update:own")],
  },
  {
    apiName: "agent_page_builder",
    label: { en: "Agent: page builder", es: "Agente: páginas", de: "Agent: Seitenbau" },
    description: "Omy limit (D8): reads the schema and drafts Pages; never publishes, places or shares.",
    permissions: ["schema:read:all", "page:read:own", "page:create:own", "page:update:own"],
  },
  {
    apiName: "agent_schema_designer",
    label: { en: "Agent: schema designer", es: "Agente: diseño de datos", de: "Agent: Datenmodell" },
    description: "Omy limit (D21): reads; proposes objects, fields and record types for a schema admin to approve.",
    permissions: ["*:read:all", "schema:propose:all"],
  },
];

/** Agent roles are limits for Omy agents, never a human's role. */
export const AGENT_ROLE_NAMES: readonly string[] = DEFAULT_ROLES.filter((r) => r.apiName.startsWith("agent_")).map((r) => r.apiName);
