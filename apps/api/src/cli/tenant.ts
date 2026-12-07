/**
 * Platform operator CLI (D11, D27). Every command but `templates` names the operator (a platform admin) by email.
 *   pnpm --filter @terr/api tenant templates
 *   pnpm --filter @terr/api tenant admin-grant <email> [--operator <email>]      (the first grant needs no operator)
 *   pnpm --filter @terr/api tenant create --name "Club" --owner <email> [--owner-name "Ana Ruiz"]
 *        [--template clubs-memberships] [--locale es] [--currency EUR] --operator <email>
 *   pnpm --filter @terr/api tenant suspend|resume <tenant-id> --operator <email>
 *   pnpm --filter @terr/api tenant limit <tenant-id> <name> <value|none> --operator <email>
 *   pnpm --filter @terr/api tenant list --operator <email>
 * Needs TERR_SYSTEM_DATABASE_URL (and for `create`: TERR_AUTH_KEY, and TERR_APP_DATABASE_URL to apply a template).
 * The owner's invite link is printed once; give it to them over a trusted channel.
 */
import { AuthService, parseAuthKey } from "@terr/auth";
import { createTenant, grantPlatformAdmin, listTenants, loadActor, runCommand, setTenantLimit, setTenantStatus, TENANT_LIMITS, type TenantLimit } from "@terr/db";
import { domainRegistry, listTemplates, loadTemplate } from "@terr/domain";
import pg from "pg";
import { loadConfig } from "../config.js";

const argv = process.argv.slice(2);
const [command, ...rest] = argv;
const flag = (name: string): string | undefined => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const positional = rest.filter((a, i) => !a.startsWith("--") && !rest[i - 1]?.startsWith("--"));
const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};

if (command === "templates") {
  for (const name of listTemplates()) {
    const t = loadTemplate(name);
    process.stdout.write(`${name} v${t.version}: ${t.description}\n`);
  }
  process.exit(0);
}

const config = loadConfig();
if (!config.TERR_SYSTEM_DATABASE_URL) fail("TERR_SYSTEM_DATABASE_URL is required");
const system = new pg.Pool({ connectionString: config.TERR_SYSTEM_DATABASE_URL, max: 2 });

async function userId(email: string): Promise<string> {
  const { rows } = await system.query<{ id: string }>("select id from users where lower(email) = lower($1)", [email]);
  return rows[0]?.id ?? fail(`no user with email ${email}`);
}
const operator = async () => userId(flag("operator") ?? fail("--operator <email> is required"));

try {
  switch (command) {
    case "admin-grant": {
      const target = await userId(positional[0] ?? fail("usage: admin-grant <email> [--operator <email>]"));
      await grantPlatformAdmin(system, flag("operator") ? await operator() : null, target);
      process.stdout.write("granted\n");
      break;
    }
    case "create": {
      const op = await operator();
      const name = flag("name") ?? fail("--name is required");
      const ownerEmail = flag("owner") ?? fail("--owner <email> is required");
      const templateName = flag("template");
      const template = templateName ? loadTemplate(templateName) : undefined;
      const locale = flag("locale") as "en" | "es" | "de" | undefined;
      if (locale && !["en", "es", "de"].includes(locale)) fail("--locale is en, es or de");
      const auth = new AuthService({ pool: system, authKey: parseAuthKey(config.TERR_AUTH_KEY) });
      const invite = await auth.createInvite(ownerEmail, flag("owner-name") ?? ownerEmail);
      const currency = flag("currency");
      const tenantId = await createTenant(system, op, {
        name,
        ownerUserId: invite.userId,
        ...(template ? { template: { name: template.name, version: template.version } } : {}),
        ...(locale ? { defaultLocale: locale } : {}),
        ...(currency ? { defaultCurrency: currency.toUpperCase() } : {}),
      });
      process.stdout.write(`tenant ${tenantId} created\n`);
      if (template) {
        if (!config.TERR_APP_DATABASE_URL) fail("TERR_APP_DATABASE_URL is required to apply a template");
        const app = new pg.Pool({ connectionString: config.TERR_APP_DATABASE_URL, max: 1 });
        try {
          // Applied in the owner's name through the normal admin commands; the audit log shows this tool as the client.
          const actor = await loadActor(app, { tenantId, userId: invite.userId, clientId: "platform:tenant-create" });
          if (!actor) fail("the owner is not a member of the new tenant");
          const out = await runCommand(app, domainRegistry(), actor!, "config.apply", { bundle: template.bundle });
          process.stdout.write(`template ${template.name} v${template.version} applied: ${JSON.stringify(out.status === "executed" ? out.result : out)}\n`);
        } finally {
          await app.end();
        }
      }
      const base = config.TERR_WEB_ORIGIN ?? config.TERR_PUBLIC_URL;
      process.stdout.write(`Owner invite for ${ownerEmail} (expires ${invite.expiresAt.toISOString()}):\n${base}/accept-invite#token=${invite.token}\n`);
      break;
    }
    case "suspend":
    case "resume":
      await setTenantStatus(system, await operator(), positional[0] ?? fail(`usage: ${command} <tenant-id>`), command === "suspend" ? "suspended" : "active");
      process.stdout.write(`${command === "suspend" ? "suspended" : "resumed"}\n`);
      break;
    case "limit": {
      const [tenantId, name, value] = positional;
      if (!tenantId || !name || !value) fail(`usage: limit <tenant-id> <${TENANT_LIMITS.join("|")}> <value|none>`);
      await setTenantLimit(system, await operator(), tenantId!, name as TenantLimit, value === "none" ? null : Number(value));
      process.stdout.write("limit set\n");
      break;
    }
    case "list":
      for (const t of await listTenants(system, await operator())) {
        process.stdout.write(`${t.id}  ${t.status.padEnd(9)} ${t.kind.padEnd(10)} ${(t.template ?? "-").padEnd(18)} ${t.name}  ${JSON.stringify(t.limits)}\n`);
      }
      break;
    default:
      fail("commands: templates, admin-grant, create, suspend, resume, limit, list (see the file header)");
  }
} finally {
  await system.end();
}
