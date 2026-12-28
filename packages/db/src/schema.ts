/**
 * Typed view of the database for Drizzle queries. The SQL migrations (migrations/*.sql) remain the ONLY
 * source of truth for the schema: Drizzle never generates or runs migrations here. `test/schema.int.test.ts`
 * compares this file with a migrated real Postgres and fails on any drift (missing table or column, type,
 * nullability), so a migration and this file always change in the same commit.
 */
import { bigint, boolean, customType, date, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, time, timestamp, uuid } from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });
/** Generated full-text column (0016); read-only, never selected into command results. */
const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
/** pgvector column without a fixed size (one table for every embedding model, 0016). */
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => "vector",
  toDriver: (v) => `[${v.join(",")}]`,
  fromDriver: (v) => JSON.parse(v) as number[],
});

/** Custom field types (domain-model §4); the same list for standard fields described in field_definitions. */
export const FIELD_TYPES = ["text", "long_text", "email", "phone", "url", "number", "currency", "date", "datetime", "boolean", "picklist", "multi_picklist", "reference", "user"] as const;

/** Structured address (domain-model §4.1); country is ISO 3166-1 alpha-2. */
export interface Address {
  street?: string;
  city?: string;
  postal_code?: string;
  region?: string;
  country?: string;
}

// 0001 platform -----------------------------------------------------------------------------------------
export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  mcpEnabled: boolean("mcp_enabled").notNull().default(false),
  mcpBetaTools: boolean("mcp_beta_tools").notNull().default(false),
  mcpDirectWrites: boolean("mcp_direct_writes").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
  // 0013
  defaultLocale: text("default_locale", { enum: ["en", "es", "de"] }).notNull().default("en"),
  defaultCurrency: text("default_currency"),
  // 0016
  semanticSearch: boolean("semantic_search").notNull().default(false),
  // 0018
  kind: text("kind", { enum: ["production", "sandbox"] }).notNull().default("production"),
  parentTenantId: uuid("parent_tenant_id"),
  status: text("status", { enum: ["active", "suspended", "deleting"] }).notNull().default("active"),
  template: text("template"),
  templateVersion: integer("template_version"),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  // 0013
  locale: text("locale", { enum: ["en", "es", "de"] }),
  timezone: text("timezone"),
});

export const memberships = pgTable(
  "memberships",
  {
    tenantId: uuid("tenant_id").notNull(),
    userId: uuid("user_id").notNull(),
    role: text("role").notNull(),
    teamIds: uuid("team_ids").array().notNull().default([]),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId] })],
);

export const objectDefinitions = pgTable(
  "object_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    apiName: text("api_name").notNull(),
    label: jsonb("label").$type<Partial<Record<string, string>>>().notNull(),
    isCustom: boolean("is_custom").notNull().default(false),
    auditLogged: boolean("audit_logged").notNull().default(true),
    mcpExposed: boolean("mcp_exposed").notNull().default(false),
    aiGuidance: text("ai_guidance"),
    version: integer("version").notNull().default(1),
    // 0006
    sharingDefault: text("sharing_default", { enum: ["private", "team_read", "tenant_read", "tenant_read_write"] })
      .notNull()
      .default("private"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const fieldDefinitions = pgTable(
  "field_definitions",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    objectId: uuid("object_id").notNull(),
    apiName: text("api_name").notNull(),
    label: jsonb("label").$type<Partial<Record<string, string>>>().notNull(),
    type: text("type", { enum: FIELD_TYPES }).notNull(),
    options: jsonb("options"),
    required: boolean("required").notNull().default(false),
    defaultValue: jsonb("default_value"),
    mcpExposed: boolean("mcp_exposed").notNull().default(false),
    sensitivity: text("sensitivity", { enum: ["normal", "personal", "restricted"] }).notNull().default("normal"),
    aiGuidance: text("ai_guidance"),
    version: integer("version").notNull().default(1),
    // 0010
    isCustom: boolean("is_custom").notNull().default(true),
    position: integer("position").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const accounts = pgTable(
  "accounts",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    website: text("website"),
    ownerId: uuid("owner_id").notNull(),
    teamId: uuid("team_id"),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    externalId: text("external_id"),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
    deletedAt: ts("deleted_at"),
    search: tsvector("search"), // 0016, generated
    // 0007
    domain: text("domain"),
    industry: text("industry"),
    phone: text("phone"),
    billingAddress: jsonb("billing_address").$type<Address>(),
    shippingAddress: jsonb("shipping_address").$type<Address>(),
    country: text("country"),
    vatId: text("vat_id"),
    employeeCount: integer("employee_count"),
    annualRevenue: numeric("annual_revenue", { precision: 18, scale: 2 }),
    annualRevenueCurrency: text("annual_revenue_currency"),
    parentAccountId: uuid("parent_account_id"),
    language: text("language"),
    description: text("description"),
    // 0011
    recordTypeId: uuid("record_type_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const agentProposals = pgTable(
  "agent_proposals",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    principalId: uuid("principal_id").notNull(),
    onBehalfOfUserId: uuid("on_behalf_of_user_id"),
    clientId: text("client_id"),
    agentId: text("agent_id"),
    command: text("command").notNull(),
    targetObject: text("target_object").notNull(),
    targetId: uuid("target_id"),
    arguments: jsonb("arguments").notNull(),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull().default({}),
    summary: text("summary").notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected", "executed", "failed", "conflict", "expired"] })
      .notNull()
      .default("pending"),
    decidedBy: uuid("decided_by"),
    decidedAt: ts("decided_at"),
    feedback: text("feedback"),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

/** Append-only: write it only through the command layer's audit port (hash chain). */
export const auditLog = pgTable(
  "audit_log",
  {
    tenantId: uuid("tenant_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    at: ts("at").notNull().defaultNow(),
    userId: uuid("user_id"),
    actorType: text("actor_type").notNull(),
    clientId: text("client_id"),
    agentId: text("agent_id"),
    proposalId: uuid("proposal_id"),
    workflowId: uuid("workflow_id"), workflowVersion: integer("workflow_version"), workflowRunId: uuid("workflow_run_id"),
    integrationId: uuid("integration_id"), integrationRunId: uuid("integration_run_id"),
    command: text("command").notNull(),
    objectType: text("object_type").notNull(),
    data: jsonb("data"), // null once redacted (0017)
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
    // 0017
    hashVersion: smallint("hash_version").notNull().default(1),
    dataSha256: text("data_sha256"),
    redactedAt: ts("redacted_at"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.seq] })],
);

export const outbox = pgTable(
  "outbox",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    dispatchedAt: ts("dispatched_at"),
    attempts: integer("attempts").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// 0002 command policies ---------------------------------------------------------------------------------
export const commandPolicies = pgTable(
  "command_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    command: text("command").notNull(),
    policy: text("policy", { enum: ["propose"] }).notNull().default("propose"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.command] })],
);

// 0003 auth (terr_system only) --------------------------------------------------------------------------
export const userCredentials = pgTable("user_credentials", {
  userId: uuid("user_id").primaryKey(),
  passwordHash: text("password_hash"),
  passwordChangedAt: ts("password_changed_at"),
  totpSecretEnc: text("totp_secret_enc"),
  totpEnabledAt: ts("totp_enabled_at"),
  totpLastStep: bigint("totp_last_step", { mode: "bigint" }),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: ts("locked_until"),
});

export const recoveryCodes = pgTable(
  "recovery_codes",
  {
    userId: uuid("user_id").notNull(),
    codeHash: text("code_hash").notNull(),
    usedAt: ts("used_at"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.codeHash] })],
);

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull(),
  stage: text("stage", { enum: ["mfa", "enroll", "full"] }).notNull(),
  activeTenantId: uuid("active_tenant_id"),
  mfaAttempts: integer("mfa_attempts").notNull().default(0),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
});

export const userInvites = pgTable("user_invites", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
});

// 0004 access model -------------------------------------------------------------------------------------
export const permissionSets = pgTable(
  "permission_sets",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    apiName: text("api_name").notNull(),
    kind: text("kind", { enum: ["role", "set"] }).notNull(),
    label: jsonb("label").$type<Partial<Record<"en" | "es" | "de", string>>>().notNull(),
    description: text("description"),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const permissionSetItems = pgTable(
  "permission_set_items",
  {
    tenantId: uuid("tenant_id").notNull(),
    permissionSetId: uuid("permission_set_id").notNull(),
    object: text("object").notNull(),
    action: text("action", { enum: ["read", "create", "update", "delete", "share", "approve", "export", "admin"] }).notNull(),
    scope: text("scope", { enum: ["own", "team", "all"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.permissionSetId, t.object, t.action] })],
);

export const fieldRules = pgTable(
  "field_rules",
  {
    tenantId: uuid("tenant_id").notNull(),
    permissionSetId: uuid("permission_set_id").notNull(),
    object: text("object").notNull(),
    field: text("field").notNull(),
    access: text("access", { enum: ["hidden", "read", "edit"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.permissionSetId, t.object, t.field] })],
);

export const userPermissionSets = pgTable(
  "user_permission_sets",
  {
    tenantId: uuid("tenant_id").notNull(),
    userId: uuid("user_id").notNull(),
    permissionSetId: uuid("permission_set_id").notNull(),
    grantedBy: uuid("granted_by"),
    grantedAt: ts("granted_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.userId, t.permissionSetId] })],
);

// 0005 webhooks -----------------------------------------------------------------------------------------
export const webhookEndpoints = pgTable(
  "webhook_endpoints",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    url: text("url").notNull(),
    description: text("description"),
    eventTypes: text("event_types").array().notNull(),
    secretEnc: text("secret_enc").notNull(),
    active: boolean("active").notNull().default(true),
    disabledReason: text("disabled_reason"),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    eventId: uuid("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status", { enum: ["pending", "delivered", "dead"] }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    createdAt: ts("created_at").notNull().defaultNow(),
    deliveredAt: ts("delivered_at"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// 0006 sharing ------------------------------------------------------------------------------------------
export const teams = pgTable(
  "teams",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    apiName: text("api_name").notNull(),
    label: jsonb("label").$type<Partial<Record<"en" | "es" | "de", string>>>().notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

/** Write it only through `<object>.share` / `<object>.unshare` (audited; never over MCP or by Omy). */
export const recordShares = pgTable(
  "record_shares",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    objectType: text("object_type").notNull(),
    recordId: uuid("record_id").notNull(),
    granteeType: text("grantee_type", { enum: ["user", "team"] }).notNull(),
    granteeId: uuid("grantee_id").notNull(),
    access: text("access", { enum: ["read", "edit"] }).notNull(),
    grantedBy: uuid("granted_by").notNull(),
    grantedAt: ts("granted_at").notNull().defaultNow(),
    expiresAt: ts("expires_at"),
    reason: text("reason"),
    ruleId: uuid("rule_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// 0007 accounts + contacts ------------------------------------------------------------------------------
export const contacts = pgTable(
  "contacts",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    firstName: text("first_name"),
    lastName: text("last_name").notNull(),
    email: text("email"),
    phone: text("phone"),
    mobile: text("mobile"),
    title: text("title"),
    accountId: uuid("account_id"),
    language: text("language"),
    mailingAddress: jsonb("mailing_address").$type<Address>(),
    linkedinUrl: text("linkedin_url"),
    lawfulBasis: text("lawful_basis", { enum: ["consent", "contract", "legitimate_interest", "legal_obligation"] }),
    consentAt: ts("consent_at"),
    consentSource: text("consent_source"),
    doNotContact: boolean("do_not_contact").notNull().default(false),
    ownerId: uuid("owner_id").notNull(),
    teamId: uuid("team_id"),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    externalId: text("external_id"),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
    deletedAt: ts("deleted_at"),
    search: tsvector("search"), // 0016, generated
    // 0011
    recordTypeId: uuid("record_type_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const accountContacts = pgTable(
  "account_contacts",
  {
    tenantId: uuid("tenant_id").notNull(),
    accountId: uuid("account_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    role: text("role"),
    isPrimary: boolean("is_primary").notNull().default(false),
    startedAt: date("started_at"),
    endedAt: date("ended_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.accountId, t.contactId] })],
);

// 0008 pipelines + deals --------------------------------------------------------------------------------
type Label = Partial<Record<string, string>>;

export const pipelines = pgTable(
  "pipelines",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    apiName: text("api_name").notNull(),
    label: jsonb("label").$type<Label>().notNull(),
    object: text("object", { enum: ["deal"] }).notNull().default("deal"),
    isDefault: boolean("is_default").notNull().default(false),
    currency: text("currency"),
    active: boolean("active").notNull().default(true),
    position: integer("position").notNull().default(0),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    pipelineId: uuid("pipeline_id").notNull(),
    apiName: text("api_name").notNull(),
    label: jsonb("label").$type<Label>().notNull(),
    position: integer("position").notNull(),
    probability: integer("probability").notNull(),
    kind: text("kind", { enum: ["open", "won", "lost"] }).notNull(),
    rottingDays: integer("rotting_days"),
    requiredFields: text("required_fields").array().notNull().default([]),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const deals = pgTable(
  "deals",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    name: text("name").notNull(),
    accountId: uuid("account_id").notNull(),
    pipelineId: uuid("pipeline_id").notNull(),
    stageId: uuid("stage_id").notNull(),
    status: text("status", { enum: ["open", "won", "lost"] }).notNull().default("open"),
    amount: numeric("amount", { precision: 18, scale: 2 }),
    currency: text("currency"),
    closeDate: date("close_date"),
    probability: integer("probability"),
    lostReason: text("lost_reason"),
    nextStep: text("next_step"),
    nextStepDate: date("next_step_date"),
    description: text("description"),
    stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
    ownerId: uuid("owner_id").notNull(),
    teamId: uuid("team_id"),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    externalId: text("external_id"),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
    deletedAt: ts("deleted_at"),
    search: tsvector("search"), // 0016, generated
    // 0011
    recordTypeId: uuid("record_type_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const dealContacts = pgTable(
  "deal_contacts",
  {
    tenantId: uuid("tenant_id").notNull(),
    dealId: uuid("deal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    role: text("role", { enum: ["decision_maker", "champion", "user", "other"] }).notNull().default("other"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.dealId, t.contactId] })],
);

/** Append-only; written by a database trigger on every stage change. */
export const dealStageHistory = pgTable(
  "deal_stage_history",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull().defaultRandom(),
    dealId: uuid("deal_id").notNull(),
    fromStageId: uuid("from_stage_id"),
    toStageId: uuid("to_stage_id").notNull(),
    changedAt: ts("changed_at").notNull().defaultNow(),
    changedBy: uuid("changed_by"),
    amount: numeric("amount", { precision: 18, scale: 2 }),
    probability: integer("probability"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// 0009 activities + tasks -------------------------------------------------------------------------------
export const activities = pgTable(
  "activities",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    type: text("type", { enum: ["note", "call", "meeting"] }).notNull(),
    status: text("status", { enum: ["done", "draft"] }).notNull().default("done"),
    subject: text("subject"),
    body: text("body"),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
    durationMinutes: integer("duration_minutes"),
    direction: text("direction", { enum: ["inbound", "outbound"] }),
    outcome: text("outcome"),
    language: text("language"),
    ownerId: uuid("owner_id").notNull(),
    teamId: uuid("team_id"),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    externalId: text("external_id"),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
    deletedAt: ts("deleted_at"),
    search: tsvector("search"), // 0016, generated
    // 0011
    recordTypeId: uuid("record_type_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const tasks = pgTable(
  "tasks",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    subject: text("subject").notNull(),
    description: text("description"),
    dueDate: date("due_date"),
    remindAt: ts("remind_at"),
    dueTime: time("due_time"),
    priority: text("priority", { enum: ["low", "normal", "high"] }).notNull().default("normal"),
    status: text("status", { enum: ["open", "in_progress", "done", "cancelled"] }).notNull().default("open"),
    completedAt: ts("completed_at"),
    assigneeId: uuid("assignee_id"),
    ownerId: uuid("owner_id").notNull(),
    teamId: uuid("team_id"),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    externalId: text("external_id"),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
    deletedAt: ts("deleted_at"),
    // 0011
    recordTypeId: uuid("record_type_id"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

const linkColumns = {
  objectType: text("object_type").notNull(),
  recordId: uuid("record_id").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
};

export const activityLinks = pgTable(
  "activity_links",
  { tenantId: uuid("tenant_id").notNull(), activityId: uuid("activity_id").notNull(), ...linkColumns },
  (t) => [primaryKey({ columns: [t.tenantId, t.activityId, t.objectType, t.recordId] })],
);

export const taskLinks = pgTable(
  "task_links",
  { tenantId: uuid("tenant_id").notNull(), taskId: uuid("task_id").notNull(), ...linkColumns },
  (t) => [primaryKey({ columns: [t.tenantId, t.taskId, t.objectType, t.recordId] })],
);

// 0011 record types --------------------------------------------------------------------------------------
export const recordTypes = pgTable(
  "record_types",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    objectType: text("object_type").notNull(),
    apiName: text("api_name").notNull(),
    label: jsonb("label").$type<Partial<Record<string, string>>>().notNull(),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    pipelineId: uuid("pipeline_id"),
    picklistValues: jsonb("picklist_values").$type<Record<string, string[]>>().notNull().default({}),
    requiredFields: text("required_fields").array().notNull().default([]),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    aiExcluded: boolean("ai_excluded").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const recordTypeAssignments = pgTable(
  "record_type_assignments",
  {
    tenantId: uuid("tenant_id").notNull(),
    recordTypeId: uuid("record_type_id").notNull(),
    permissionSetId: uuid("permission_set_id").notNull(),
    objectType: text("object_type").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.recordTypeId, t.permissionSetId] })],
);

// 0012 custom objects -------------------------------------------------------------------------------------
/** Records of every custom object (object_type = the object's api_name). */
export const records = pgTable(
  "records",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    objectType: text("object_type").notNull(),
    name: text("name").notNull(),
    ownerId: uuid("owner_id").notNull(),
    teamId: uuid("team_id"),
    recordTypeId: uuid("record_type_id"),
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    version: integer("version").notNull().default(1),
    externalId: text("external_id"),
    source: text("source"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
    deletedAt: ts("deleted_at"),
    search: tsvector("search"), // 0016, generated
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const recordLinks = pgTable(
  "record_links",
  {
    tenantId: uuid("tenant_id").notNull(),
    fromObject: text("from_object").notNull(),
    fromId: uuid("from_id").notNull(),
    toObject: text("to_object").notNull(),
    toId: uuid("to_id").notNull(),
    relation: text("relation").notNull().default("related"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.fromObject, t.fromId, t.toObject, t.toId, t.relation] })],
);

export const importMappings = pgTable(
  "import_mappings",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    objectType: text("object_type").notNull(),
    name: text("name").notNull(),
    columns: jsonb("columns").$type<Record<string, string>>().notNull(),
    defaults: jsonb("defaults").$type<Record<string, unknown>>().notNull().default({}),
    source: text("source").notNull().default("csv"),
    transforms: jsonb("transforms").notNull().default({}),
    reviewedVersion: integer("reviewed_version"),
    sourceHash: text("source_hash"),
    targetHash: text("target_hash"),
    checkedAt: ts("checked_at"),
    sensitiveHash: text("sensitive_hash"),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const importJobs = pgTable(
  "import_jobs",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    mode: text("mode").notNull(),
    previewId: uuid("preview_id"),
    objectType: text("object_type").notNull(),
    fileName: text("file_name").notNull(),
    fileSha256: text("file_sha256").notNull(),
    mappingId: uuid("mapping_id"),
    mappingVersion: integer("mapping_version"),
    review: jsonb("review"),
    nextRow: integer("next_row").notNull().default(0),
    content: text("content"),
    rowCount: integer("row_count").notNull(),
    mapping: jsonb("mapping").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("queued"),
    counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
    report: jsonb("report").$type<unknown[]>().notNull().default([]),
    error: text("error"),
    errorsCsv: text("errors_csv"),
    createdBy: uuid("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const embeddings = pgTable(
  "embeddings",
  {
    tenantId: uuid("tenant_id").notNull(),
    objectType: text("object_type").notNull(),
    recordId: uuid("record_id").notNull(),
    chunk: integer("chunk").notNull().default(0),
    model: text("model").notNull(),
    dims: integer("dims").notNull(),
    contentSha256: text("content_sha256").notNull(),
    embedding: vector("embedding").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.objectType, t.recordId, t.model, t.chunk] })],
);

export const tenantLimits = pgTable(
  "tenant_limits",
  {
    tenantId: uuid("tenant_id").notNull(),
    name: text("name").notNull(),
    value: bigint("value", { mode: "number" }),
    setBy: uuid("set_by").notNull(),
    setAt: ts("set_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.name] })],
);

export const platformAdmins = pgTable("platform_admins", {
  userId: uuid("user_id").primaryKey(),
  grantedAt: ts("granted_at").notNull().defaultNow(),
  grantedBy: uuid("granted_by"),
});

export const platformEvents = pgTable("platform_events", {
  id: uuid("id").primaryKey(),
  at: ts("at").notNull().defaultNow(),
  operatorId: uuid("operator_id").notNull(),
  action: text("action").notNull(),
  tenantId: uuid("tenant_id"),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
});

export const configSnapshots = pgTable(
  "config_snapshots",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    hash: text("hash").notNull(),
    bundle: jsonb("bundle").$type<Record<string, unknown>>().notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// AI egress policy (0020, D31).
export const aiObjectPolicies = pgTable(
  "ai_object_policies",
  {
    tenantId: uuid("tenant_id").notNull(),
    objectType: text("object_type").notNull(),
    access: text("access", { enum: ["none", "read"] }).notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    updatedBy: uuid("updated_by"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.objectType] })],
);

export const aiFieldBlocks = pgTable(
  "ai_field_blocks",
  {
    tenantId: uuid("tenant_id").notNull(),
    objectType: text("object_type").notNull(),
    field: text("field").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.objectType, t.field] })],
);

export const tenantAiSettings = pgTable("tenant_ai_settings", {
  tenantId: uuid("tenant_id").primaryKey(),
  personalData: boolean("personal_data").notNull().default(false),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
});

export const aiExclusions = pgTable(
  "ai_exclusions",
  {
    tenantId: uuid("tenant_id").notNull(),
    objectType: text("object_type").notNull(),
    recordId: uuid("record_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by"),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.objectType, t.recordId] })],
);

// MCP personal access tokens (0021, D33). Only the SHA-256 of a token is stored.
export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    userId: uuid("user_id").notNull(),
    label: text("label").notNull(),
    profile: text("profile", { enum: ["read", "write-propose"] }).notNull(),
    tokenHash: bytea("token_hash").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    lastUsedAt: ts("last_used_at"),
    objects: jsonb("objects").$type<Record<string, "read" | "propose">>(),
    recordScope: text("record_scope", { enum: ["own", "team", "all"] }).notNull().default("all"),
    directWrites: boolean("direct_writes").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

// OAuth authorization server (0022, D34). Tokens and codes are stored as SHA-256 only.
export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  registeredVia: text("registered_via", { enum: ["dcr", "operator", "cimd"] }).notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastUsedAt: ts("last_used_at"),
  fetchedAt: ts("fetched_at"),
  freshUntil: ts("fresh_until"),
});

export const oauthGrants = pgTable(
  "oauth_grants",
  {
    tenantId: uuid("tenant_id").notNull(),
    id: uuid("id").notNull(),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    userId: uuid("user_id").notNull(),
    profile: text("profile", { enum: ["read", "write-propose"] }).notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at"),
    revokedAt: ts("revoked_at"),
    objects: jsonb("objects").$type<Record<string, "read" | "propose">>(),
    recordScope: text("record_scope", { enum: ["own", "team", "all"] }).notNull().default("all"),
    expiresAt: ts("expires_at"),
    directWrites: boolean("direct_writes").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.id] })],
);

export const oauthCodes = pgTable("oauth_codes", {
  codeHash: bytea("code_hash").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  grantId: uuid("grant_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
});

export const oauthTokens = pgTable("oauth_tokens", {
  tokenHash: bytea("token_hash").primaryKey(),
  tenantId: uuid("tenant_id").notNull(),
  grantId: uuid("grant_id").notNull(),
  kind: text("kind", { enum: ["access", "refresh"] }).notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
});

export const taskNotifications = pgTable("task_notifications", {
  tenantId: uuid("tenant_id").notNull(),
  id: uuid("id").notNull().defaultRandom(),
  taskId: uuid("task_id").notNull(),
  recipientId: uuid("recipient_id").notNull(),
  remindAt: ts("remind_at").notNull(),
  readAt: ts("read_at"),
}, t => [primaryKey({ columns: [t.tenantId,t.id] })]);

// 0029 Record page layouts
export const recordLayouts = pgTable("record_layouts",{
  tenantId:uuid("tenant_id").notNull(), id:uuid("id").notNull(), objectType:text("object_type").notNull(),
  recordTypeId:uuid("record_type_id"),sections:jsonb("sections").notNull(),panels:text("panels").array().notNull(),
  version:integer("version").notNull().default(1),updatedAt:ts("updated_at").notNull().defaultNow()
}, t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0030 Named list views
export const savedViews=pgTable("saved_views",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),userId:uuid("user_id").notNull(),objectType:text("object_type").notNull(),
  name:text("name").notNull(),criteria:jsonb("criteria").notNull(),version:integer("version").notNull().default(1),
  updatedAt:ts("updated_at").notNull().defaultNow()
}, t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0031 Private Home dashboards
export const dashboards=pgTable("dashboards",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),settings:jsonb("settings").notNull(),
  version:integer("version").notNull().default(1),updatedAt:ts("updated_at").notNull().defaultNow()
}, t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0032 Parent-bound files. The four reference columns are generated in SQL.
export const recordAttachments=pgTable("record_attachments",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),objectType:text("object_type").notNull(),recordId:uuid("record_id").notNull(),
  fileName:text("file_name").notNull(),mediaType:text("media_type").notNull(),content:bytea("content").notNull(),
  uploadedBy:uuid("uploaded_by").notNull(),createdAt:ts("created_at").notNull().defaultNow(),
  accountRef:uuid("account_ref"),contactRef:uuid("contact_ref"),dealRef:uuid("deal_ref"),customRef:uuid("custom_ref")
}, t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0033 Pages. The migration owns the scope-specific generated columns.
const revisions = customType<{ data: number[] }>({ dataType: () => "int4[]" });
export const pages = pgTable("pages", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), kind: text("kind").notNull(),
  slug: text("slug").notNull(), ownerId: uuid("owner_id").notNull(), teamId: uuid("team_id"),
  status: text("status").notNull().default("draft"), version: integer("version").notNull().default(1),
  latest: integer("latest").notNull().default(1), live: integer("live"), released: revisions("released").notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(), updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by").notNull(), deletedAt: ts("deleted_at"),
  audience: text("audience").notNull().default("people"), submitted: integer("submitted"),
  submittedAt: ts("submitted_at"), reviewNote: text("review_note"),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const appConnections = pgTable("app_connections", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), apiName: text("api_name").notNull(),
  label: text("label").notNull(), baseUrl: text("base_url").notNull(), auth: text("auth").notNull(),
  headerName: text("header_name"), keyEnc: text("key_enc"), requests: jsonb("requests").notNull(),
  preview: boolean("preview").notNull().default(false), enabled: boolean("enabled").notNull().default(true),
  version: integer("version").notNull().default(1), updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by").notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const pageVersions = pgTable("page_versions", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), pageId: uuid("page_id").notNull(),
  number: integer("number").notNull(), title: text("title").notNull(), html: text("html").notNull(), manifest: jsonb("manifest").notNull(),
  sha256: text("sha256").notNull(), sizeBytes: integer("size_bytes").notNull(), summary: text("summary").notNull(),
  createdBy: uuid("created_by").notNull(), clientId: text("client_id"), agentId: text("agent_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const pagePlacements = pgTable("page_placements", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), pageId: uuid("page_id").notNull(),
  objectType: text("object_type"), slot: text("slot").notNull(), recordTypeId: uuid("record_type_id"),
  position: integer("position").notNull().default(0), placedBy: uuid("placed_by").notNull(), placedAt: ts("placed_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const pageData = pgTable("page_data", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), pageId: uuid("page_id").notNull(),
  scope: text("scope").notNull(), userId: uuid("user_id"), objectType: text("object_type"), recordId: uuid("record_id"),
  key: text("key").notNull(), value: jsonb("value").notNull(), version: integer("version").notNull().default(1),
  updatedAt: ts("updated_at").notNull().defaultNow(), updatedBy: uuid("updated_by").notNull(),
  accountRef: uuid("account_ref"), contactRef: uuid("contact_ref"), dealRef: uuid("deal_ref"), customRef: uuid("custom_ref"),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

/** W1: immutable definitions, independent live/draft pointers and resumable steps. */
export const workflows = pgTable("workflows", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), apiName: text("api_name").notNull(),
  objectType: text("object_type").notNull(), status: text("status").notNull().default("draft"),
  latest: integer("latest").notNull().default(1), active: integer("active"), version: integer("version").notNull().default(1),
  checkedHash: text("checked_hash"), reason: text("reason"), nextAt: ts("next_at"),
  createdBy: uuid("created_by").notNull(), updatedAt: ts("updated_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);
export const workflowVersions = pgTable("workflow_versions", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), workflowId: uuid("workflow_id").notNull(),
  number: integer("number").notNull(), label: jsonb("label").notNull(), runAs: uuid("run_as").notNull(),
  definition: jsonb("definition").notNull(), createdBy: uuid("created_by").notNull(), createdAt: ts("created_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);
export const workflowRuns = pgTable("workflow_runs", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), workflowId: uuid("workflow_id").notNull(),
  number: integer("number").notNull(), runAs: uuid("run_as").notNull(), recordId: uuid("record_id").notNull(),
  recordVersion: integer("record_version").notNull(), sourceKey: text("source_key").notNull(),
  path: jsonb("path").notNull().default([]), prior: jsonb("prior").notNull().default({}),
  status: text("status").notNull().default("queued"), step: integer("step").notNull().default(0),
  attempts: integer("attempts").notNull().default(0), results: jsonb("results").notNull().default([]), error: text("error"),
  dueAt: ts("due_at").notNull().defaultNow(), createdAt: ts("created_at").notNull().defaultNow(), updatedAt: ts("updated_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const integrations=pgTable("integrations",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),apiName:text("api_name").notNull(),label:jsonb("label").notNull(),
  objectType:text("object_type").notNull(),runAs:uuid("run_as"),settings:jsonb("settings").notNull(),mapping:jsonb("mapping").notNull(),
  endpointEnc:text("endpoint_enc"),cursorEnc:text("cursor_enc"),checked:jsonb("checked"),lastSample:jsonb("last_sample"),
  version:integer("version").notNull().default(1),status:text("status").notNull().default("draft"),reason:text("reason"),
  nextAt:ts("next_at"),createdBy:uuid("created_by").notNull(),updatedAt:ts("updated_at").notNull().defaultNow()
},t=>[primaryKey({columns:[t.tenantId,t.id]})]);
export const integrationRuns=pgTable("integration_runs",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),integrationId:uuid("integration_id").notNull(),
  version:integer("version").notNull(),runAs:uuid("run_as").notNull(),mode:text("mode").notNull(),status:text("status").notNull().default("queued"),
  attempts:integer("attempts").notNull().default(0),dueAt:ts("due_at").notNull().defaultNow(),createdAt:ts("created_at").notNull().defaultNow(),
  updatedAt:ts("updated_at").notNull().defaultNow(),lastError:text("last_error"),rowsTotal:integer("rows_total"),
  nextRow:integer("next_row").notNull().default(0),report:jsonb("report").notNull().default([]),extra:integer("extra").notNull().default(0),payloadEnc:text("payload_enc")
},t=>[primaryKey({columns:[t.tenantId,t.id]})]);
export const inboundContactKeys=pgTable("inbound_contact_keys",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),keyHash:bytea("key_hash").notNull(),contactId:uuid("contact_id")
},t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0038 Private folders and favorites for Pages and Page studio
export const pageLibraries=pgTable("page_libraries",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),settings:jsonb("settings").notNull(),
  version:integer("version").notNull().default(1),updatedAt:ts("updated_at").notNull().defaultNow()
}, t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0039 Call assistance is kept out of the activity timeline and full-text index.
export const callSessions = pgTable("call_sessions", {
  tenantId: uuid("tenant_id").notNull(),
  id: uuid("id").notNull(),
  assistant: text("assistant", { enum: ["general", "discovery", "support"] }),
  transcript: text("transcript"),
  revision: integer("revision").notNull().default(0),
  version: integer("version").notNull().default(1),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const callFollowups = pgTable("call_followups", {
  tenantId: uuid("tenant_id").notNull(),
  id: uuid("id").notNull(),
  callId: uuid("call_id").notNull(),
  revision: integer("revision").notNull(),
  turn: integer("turn").notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

// 0040 Opt-in meeting participant reservations and daily invitation limit.
export const callParticipants = pgTable("call_participants", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(), callId: uuid("call_id").notNull(),
  createdBy: uuid("created_by").notNull(), createdAt: ts("created_at").notNull().defaultNow(),
  revision: integer("revision").notNull(), platform: text("platform").notNull(),
  meetingKey: bytea("meeting_key"), botId: uuid("bot_id"), providerAt: ts("provider_at"), state: text("state").notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

export const callBotUsage = pgTable("call_bot_usage", {
  tenantId: uuid("tenant_id").notNull(), id: uuid("id").notNull(),
  period: date("period").notNull(), invitations: integer("invitations").notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.id] })]);

// 0041, 0042 Presentation templates. No user means a workspace template.
export const presentationTemplates=pgTable("presentation_templates",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),userId:uuid("user_id"),objectType:text("object_type").notNull(),
  name:text("name").notNull(),deck:jsonb("deck").notNull(),version:integer("version").notNull().default(1),
  updatedAt:ts("updated_at").notNull().defaultNow()
}, t=>[primaryKey({columns:[t.tenantId,t.id]})]);

// 0043 Bring your own model (D48)
export const aiConnections=pgTable("ai_connections",{
  tenantId:uuid("tenant_id").primaryKey(),baseUrl:text("base_url").notNull(),model:text("model").notNull(),keyEnc:text("key_enc"),
  monthlyTokens:integer("monthly_tokens").notNull(),enabled:boolean("enabled").notNull().default(false),
  version:integer("version").notNull().default(1),updatedAt:ts("updated_at").notNull().defaultNow(),updatedBy:uuid("updated_by").notNull()
});
export const aiCalls=pgTable("ai_calls",{
  tenantId:uuid("tenant_id").notNull(),id:uuid("id").notNull(),userId:uuid("user_id").notNull(),purpose:text("purpose").notNull(),
  tokens:bigint("tokens",{mode:"number"}).notNull(),settled:boolean("settled").notNull().default(false),createdAt:ts("created_at").notNull().defaultNow()
},t=>[primaryKey({columns:[t.tenantId,t.id]})]);
