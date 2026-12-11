/**
 * Operator CLI: finish an invite in the terminal until the web UI (milestone D) has the pages for it.
 *   pnpm --filter @terr/api user:activate [--tenant <tenant-id>] [--enable-mcp] [--no-invite]
 * --no-invite: the invite was already accepted (password set) but the authenticator is not set up yet.
 * Talks to the RUNNING api over HTTP, through the same /auth and /api/commands routes the UI will use
 * (one command layer, AGENTS.md rule 3). It asks for the invite link, a new password (typed, never echoed)
 * and an authenticator code; it prints the authenticator key and the recovery codes once, to this terminal only.
 * With --tenant it selects that tenant; with --enable-mcp it then turns MCP on for it (tenant admins only).
 * Needs TERR_PUBLIC_URL (the Origin the api expects) and the api listening on TERR_PORT (or --api <url>).
 */
import { checkPasswordPolicy } from "@terr/auth";
import { loadConfig } from "../config.js";
import { createPrompter } from "./prompt.js";

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const fail = (msg: string): never => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};

const config = loadConfig();
const api = (flag("api") ?? `http://127.0.0.1:${config.TERR_PORT}`).replace(/\/$/, "");
const origin = new URL(config.TERR_PUBLIC_URL).origin;
const cookieName = config.TERR_PUBLIC_URL.startsWith("https://") ? "__Host-terr_session" : "terr_session";
const tenantId = flag("tenant");
const enableMcp = argv.includes("--enable-mcp");
const noInvite = argv.includes("--no-invite");
if (enableMcp && !tenantId) fail("--enable-mcp needs --tenant <tenant-id>");

let session: string | undefined;

async function post(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${api}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, ...(session ? { cookie: `${cookieName}=${session}` } : {}) },
    body: JSON.stringify(body),
  });
  const m = new RegExp(`${cookieName}=([^;]*)`).exec(res.headers.get("set-cookie") ?? "");
  if (m?.[1]) session = m[1];
  const text = await res.text();
  try {
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  } catch {
    return { status: res.status, json: { error: "not_json" } };
  }
}

function must(step: string, r: { status: number; json: Record<string, unknown> }): Record<string, unknown> {
  if (r.status >= 200 && r.status < 300) return r.json;
  return fail(`${step} failed: HTTP ${r.status} ${String(r.json.error ?? "")}`);
}

const prompt = createPrompter();

/** A question that must be answered: empty lines (for example the second half of a CR LF) are asked again. */
async function required(question: string): Promise<string> {
  for (;;) {
    const answer = (await prompt.ask(question)).trim();
    if (answer) return answer;
  }
}

try {
  let email: string;
  let password: string;
  if (noInvite) {
    email = await required("Email: ");
    password = await prompt.secret("Password (nothing shows as you type): ");
  } else {
    const link = await required("Invite link (or just the token): ");
    const token = /#token=([^&\s]+)/.exec(link)?.[1] ?? link;
    email = await required("Email the invite was sent to: ");
    // Checked here too, before the invite is used, so a refused password costs nothing.
    password = await prompt.secret("New password (nothing shows as you type): ");
    const problems = checkPasswordPolicy(password, email);
    if (problems.length > 0) fail(`password refused: ${problems.join("; ")}. Nothing was changed; run this again.`);
    if ((await prompt.secret("Same password again: ")) !== password) fail("the passwords differ. Nothing was changed; run this again.");
    must("accepting the invite", await post("/auth/invite/accept", { token, password }));
  }

  const login = await post("/auth/login", { email, password });
  if (login.status === 401) fail("signing in failed: email or password is wrong");
  must("signing in", login);
  if (login.json.next !== "enroll") fail(`the authenticator is already set up (stage ${String(login.json.next)}); nothing to do here`);

  const setup = must("starting the authenticator setup", await post("/auth/totp/setup", {}));
  process.stdout.write(
    "\nAdd this key to your authenticator app (shown once; it replaces any key from an earlier try):\n" +
      `  key: ${String(setup.secret)}\n  or paste this into an app that accepts links: ${String(setup.otpauthUri)}\n\n`,
  );
  let confirmed: Record<string, unknown> | undefined;
  for (let attempt = 1; attempt <= 3 && !confirmed; attempt++) {
    const r = await post("/auth/totp/confirm", { code: await required("Code from the authenticator app: ") });
    if (r.status >= 200 && r.status < 300) confirmed = r.json;
    else if (attempt < 3) process.stdout.write("That code was not accepted. Wait for the next code and try again.\n");
  }
  if (!confirmed) fail("the authenticator was not confirmed. Run this again with --no-invite.");
  const codes = Array.isArray(confirmed?.recoveryCodes) ? (confirmed.recoveryCodes as string[]) : [];
  process.stdout.write(`\nRecovery codes (shown once, keep them somewhere safe):\n${codes.map((c) => `  ${c}`).join("\n")}\n\n`);

  if (tenantId) {
    const picked = must("selecting the tenant", await post("/auth/tenant", { tenantId }));
    process.stdout.write(`Tenant ${tenantId} selected (role ${String(picked.role)}).\n`);
  }
  if (enableMcp) {
    const out = must("turning MCP on", await post("/api/commands/tenant.update_settings", { mcp_enabled: true }));
    process.stdout.write(`MCP for this tenant: ${out.status === "executed" ? "on" : `not on yet (${String(out.status)})`}\n`);
  }
  await post("/auth/logout", {});
  process.stdout.write("Done. Sign in again from the MCP client's consent page.\n");
} finally {
  prompt.close();
}
