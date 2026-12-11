/**
 * Operator CLI: a person reviews and decides agent proposals in the terminal until the approval screen (milestone D).
 *   pnpm --filter @terr/api user:proposals --tenant <tenant-id> [--api <url>]
 * Signs in as the person (email, password, authenticator code) over the same /auth and /api/commands routes the UI
 * will use, so every decision is theirs: `proposal.approve` and `proposal.reject` check who may decide, exactly as
 * for the UI (D32). Approvals stay human-only (AGENTS.md rule 6): this is a person at a terminal, never an agent.
 * Needs TERR_PUBLIC_URL (the Origin the api expects) and the api listening on TERR_PORT (or --api <url>).
 */
import { loadConfig } from "../config.js";
import { createApiSession, ok, type ApiResponse } from "./api-session.js";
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
const tenantId = flag("tenant") ?? fail("usage: user:proposals --tenant <tenant-id> [--api <url>]");
const { post, command } = createApiSession(config, flag("api"));
const prompt = createPrompter();
const out = (s: string) => process.stdout.write(`${s}\n`);

function must(step: string, r: ApiResponse): Record<string, unknown> {
  if (ok(r)) return r.json;
  return fail(`${step} failed: HTTP ${r.status} ${String(r.json.error ?? "")} ${String(r.json.message ?? "")}`.trim());
}

async function required(question: string): Promise<string> {
  for (;;) {
    const answer = (await prompt.ask(question)).trim();
    if (answer) return answer;
  }
}

/** The command's own result from an executed read (`{status: "executed", result}`). */
const resultOf = (body: Record<string, unknown>): Record<string, unknown> => (body.result ?? {}) as Record<string, unknown>;

async function signIn(): Promise<void> {
  const email = await required("Email: ");
  const password = await prompt.secret("Password (nothing shows as you type): ");
  const login = await post("/auth/login", { email, password });
  if (login.status === 401) fail("signing in failed: email or password is wrong");
  must("signing in", login);
  if (login.json.next === "enroll") fail("this account has no authenticator yet: run user:activate --no-invite first");
  for (let attempt = 1; ; attempt++) {
    const r = await post("/auth/mfa", { code: await required("Code from the authenticator app (or a recovery code): ") });
    if (ok(r)) break;
    if (attempt >= 3) fail("the code was not accepted three times; sign in again later");
    out("That code was not accepted. Wait for the next code and try again.");
  }
  const picked = must("selecting the tenant", await post("/auth/tenant", { tenantId }));
  out(`Signed in; tenant ${tenantId} (role ${String(picked.role)}).\n`);
}

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

async function review(id: string): Promise<void> {
  const p = resultOf(must("reading the proposal", await command("proposal.get", { id })));
  out(`\n${String(p.summary)}`);
  out(`  command: ${String(p.command)} on ${String(p.target_object)}${p.target_id ? ` ${String(p.target_id)}` : ""}`);
  out(`  from: ${String(p.client_id ?? p.agent_id ?? "-")}, created ${String(p.created_at)}, expires ${String(p.expires_at)}`);
  out("  proposed values:");
  for (const [k, v] of Object.entries((p.arguments ?? {}) as Record<string, unknown>)) out(`    ${k}: ${show(v)}`);
  const snapshot = Object.entries((p.snapshot ?? {}) as Record<string, unknown>);
  if (snapshot.length > 0) {
    out("  values when proposed (a change since then ends in conflict):");
    for (const [k, v] of snapshot) out(`    ${k}: ${show(v)}`);
  }
  const hidden = (p.hidden_fields ?? []) as string[];
  if (hidden.length > 0) out(`  fields you may not see: ${hidden.join(", ")}`);
  if (!p.can_decide) {
    out("  You may not decide this one.");
    return;
  }
  for (;;) {
    const choice = (await required("Approve, reject, or back? [a/r/b] ")).toLowerCase();
    if (choice === "b") return;
    if (choice === "a" || choice === "r") {
      const feedback = (await prompt.ask("Note for the agent (optional, Enter to skip): ")).trim();
      const name = choice === "a" ? "proposal.approve" : "proposal.reject";
      const r = resultOf(must(choice === "a" ? "approving" : "rejecting", await command(name, { id, ...(feedback ? { feedback } : {}) })));
      out(`  -> ${String(r.status)}${r.error ? `: ${String(r.error)}` : ""}${r.changed_fields ? ` (changed since proposed: ${show(r.changed_fields)})` : ""}`);
      if (r.result) out(`  result: ${show(r.result)}`);
      return;
    }
  }
}

try {
  await signIn();
  for (;;) {
    const items = (resultOf(must("listing proposals", await command("proposal.list", { status: "pending" }))).items ?? []) as Record<string, unknown>[];
    if (items.length === 0) out("No pending proposals.");
    items.forEach((p, i) => out(`${i + 1}. ${String(p.summary)}  [${String(p.command)}${p.can_decide ? "" : ", not yours to decide"}]`));
    const pick = (await prompt.ask("\nNumber to review, r to refresh, q to quit: ")).trim().toLowerCase();
    if (pick === "q") break;
    const n = Number(pick);
    const chosen = Number.isInteger(n) ? items[n - 1] : undefined;
    if (chosen) await review(String(chosen.id));
  }
  await post("/auth/logout", {});
} finally {
  prompt.close();
}
