/**
 * The api for the web app's browser tests (milestone D, D41). Not shipped (test/ is outside the build).
 *   TERR_TEST_DATABASE_URL=postgres://... pnpm --filter @terr/api e2e:server
 * Creates a fresh database `terr_e2e`, one fictional workspace and two signed-up people with an authenticator, writes
 * their test credentials to apps/web/e2e/.state.json (gitignored; test values only), then serves the api and the
 * built web app on http://localhost:4317. Drops the database on exit.
 */
import { decryptSecret, encryptSecret } from "@terr/core";
import { processIntegrationRuns } from "../../worker/src/integrations.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { generateFrame } from "../src/page-frame.js";
import { AuthService, base32Decode, hotp, totpStep } from "@terr/auth";
import { loadActor, runCommand, migrate, seedDefaultRoles } from "@terr/db";
import { domainRegistry } from "@terr/domain";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createMailCalendar } from "../src/mail-calendar.js";
import { loadConfig } from "../src/config.js";
import { processWorkflowRuns } from "../../worker/src/workflows.js";
import { processImportJobs } from "../../worker/src/imports.js";
import { meetingFixture } from "./meeting-fixture.js";
import { buildServer } from "../src/server.js";
import { fakeModel, says } from "./fake-model.js";
import { fakeService } from "./fake-service.js";

const adminUrl = process.env.TERR_TEST_DATABASE_URL;
if (!adminUrl) {
  process.stderr.write("TERR_TEST_DATABASE_URL is required\n");
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, "../../web");
const PORT = Number(process.env.TERR_E2E_PORT ?? 4317);
const ORIGIN = `http://localhost:${PORT}`;
const DB = "terr_e2e";
const TENANT = "00000000-0000-7000-8000-0000000e2e01";
const TENANT_NAME = "Nordlicht Test GmbH (fictional)";

const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
for (const role of ["terr_owner", "terr_app", "terr_system"]) {
  await admin.query(`do $$ begin create role ${role} nologin; exception when duplicate_object then null; end $$`);
}
await admin.query(`drop database if exists ${DB} with (force)`);
await admin.query(`create database ${DB}`);
const url = new URL(adminUrl);
url.pathname = `/${DB}`;
const su = new pg.Pool({ connectionString: url.toString(), max: 2 });
const system = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_system", max: 5 });
const app = new pg.Pool({ connectionString: url.toString(), options: "-c role=terr_app", max: 10 });
// Ending the database on exit kills open connections; that is expected.
for (const p of [su, system, app]) p.on("error", () => undefined);

await migrate(su);
await su.query("insert into tenants (id, name) values ($1, $2)", [TENANT, TENANT_NAME]);
await seedDefaultRoles(su, TENANT);

const authKey = randomBytes(32);
// Enrolment runs a minute in the past, so the tests' first code (now) is not a replay of the enrolment code.
const past = () => Date.now() - 60_000;
const enrolAuth = new AuthService({ pool: system, authKey, now: past });

async function person(email: string, name: string, role: string) {
  const password = randomBytes(18).toString("base64url");
  const invite = await enrolAuth.createInvite(email, name);
  await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, $3)", [TENANT, invite.userId, role]);
  await enrolAuth.acceptInvite(invite.token, password);
  const login = await enrolAuth.login(email, password);
  if (!login.ok || login.stage !== "enroll") throw new Error("e2e: expected an enrolment session");
  const { secret } = await enrolAuth.startEnrollment(login.token);
  await enrolAuth.confirmEnrollment(login.token, hotp(base32Decode(secret), totpStep(past())));
  return { email, password, totpSecret: secret, name, role, userId: invite.userId };
}

const newcomer = await enrolAuth.createInvite("new@example.test", "New Member");
await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'sales_rep')", [TENANT, newcomer.userId]);
const other = "00000000-0000-7000-8000-0000000e2e02";
await su.query("insert into tenants (id, name) values ($1, 'Second Workspace')", [other]);
await seedDefaultRoles(su, other);
await su.query("insert into memberships (tenant_id, user_id, role) values ($1, $2, 'read_only')", [other, newcomer.userId]);
const model=await fakeModel();
model.answer=()=>says("- {{record_name}} wants a better {{industry}} offer\n- Agree the next step");
const state = {
  model: model.origin,
  invite: newcomer.token,
  origin: ORIGIN,
  tenant: { id: TENANT, name: TENANT_NAME },
  owner: await person("e2e.owner@example.test", "Erin Owner", "owner"),
  rep: await person("e2e.rep@example.test", "Ravi Rep", "sales_rep"),
};
const actor = await loadActor(app,{tenantId:TENANT,userId:state.owner.userId});
const agent = await loadActor(app,{tenantId:TENANT,userId:state.owner.userId,actorType:"agent",agentId:"omy-drafter",agentRole:"agent_drafter",clientId:"omy"});
if (!actor || !agent) throw new Error("Missing test actors");
for (const name of ["Edit", "Reject", "Conflict"]) {
  const account = await runCommand(app,domainRegistry(),actor,"account.create",{name:"Sample "+name});
  if (account.status!=="executed") throw new Error("Missing test account");
  const targetId = (account.result as {id:string}).id;
  const proposed = await runCommand(app,domainRegistry(),agent,"account.update",{id:targetId,version:1,name:"Proposal "+name},{summary:name+" example",targetId});
  if (proposed.status!=="pending_approval") throw new Error("Missing test proposal");
  if (name==="Conflict") await runCommand(app,domainRegistry(),actor,"account.update",{id:targetId,version:1,name:"Changed since review"});
}
await runCommand(app,domainRegistry(),actor,"task.create",{subject:"Confirm meeting",remind_at:"2020-01-01T10:00:00Z"});
await system.query("select app.enqueue_task_reminders()");
// Populate pagination fixtures with real commands, outside the browser's per-person request budget.
const fixtureRegistry=domainRegistry();
async function fixture(name:string,input:object){
  const out=await runCommand(app,fixtureRegistry,actor!,name,input);
  if(out.status!=="executed")throw new Error("Unable to create list fixture");
}
await fixture("object.create",{api_name:"season",label:{en:"Test seasons"}});
await fixture("field.create",{object:"season",api_name:"industry",type:"text",label:{en:"Industry"}});
await fixture("field.create",{object:"season",api_name:"employee_count",type:"number",label:{en:"Employee count"}});
for(let n=28;n>=1;n--)await fixture("record.create",{object:"season",name:"Season "+String(n).padStart(2,"0"),custom:{industry:"Seasonal",employee_count:n}});
await fixture("record.create",{object:"season",name:"Off cycle",custom:{industry:"Different",employee_count:0}});
const statePath = resolve(webDir, "e2e/.state.json");
mkdirSync(dirname(statePath), { recursive: true });

const outside=await fakeService();
const auth = new AuthService({ pool: system, authKey });
const frame = generateFrame(readFileSync(resolve(webDir,"dist/page-frame.js"),"utf8"),ORIGIN);
const renderer=createServer((req,res)=>{
  if (req.url?.split("?")[0]!=="/" || req.method!=="GET") {res.writeHead(404).end();return;}
  res.writeHead(200,frame.headers);
  res.end(frame.body);
});
await new Promise<void>(done=>renderer.listen(0,"127.0.0.1",done));
const address=renderer.address();
if (!address || typeof address==="string") throw new Error("Missing renderer");
const pagesOrigin=`http://127.0.0.1:${address.port}`;
const inboundKey=randomBytes(32);
writeFileSync(statePath, JSON.stringify({...state,outside:outside.origin}, null, 2), { mode: 0o600 });
const server = await buildServer({
  config: loadConfig({ TERR_PUBLIC_URL: ORIGIN, TERR_PAGES_ORIGIN:pagesOrigin, TERR_WEB_DIR: resolve(webDir, "dist") }),
  auth,
  pool: app,
  meetings: { provider: meetingFixture(TENANT).provider, system },
  registry: domainRegistry(),
  // Several people sign in from one address within a minute; the default limit (5) would refuse the sixth call.
  authRate: { perMinute: 120, burst: 60 },
  services: { sealInbound:(v,c)=>encryptSecret(inboundKey,v,c), openInbound:(v,c)=>decryptSecret(inboundKey,v,c), aiPrivateOrigins:[model.origin], appPrivateOrigins:[outside.origin], mailCalendar:createMailCalendar(loadConfig({ TERR_PUBLIC_URL: ORIGIN })), inviteUser: (email: string, name: string, by: string) => auth.inviteToTenant(email, name, by) },
});
// Run the actual import worker against the isolated test database when the UI queues a job.
let pending=Promise.resolve();
server.addHook("onResponse",async(request,response)=>{
  if(response.statusCode===200&&request.url==="/api/commands/integration.queue"){
    pending=pending.then(async()=>{await processIntegrationRuns(system,app,fixtureRegistry,inboundKey,async()=>({status:503,text:""}));});
  }
  if(response.statusCode===200&&request.url==="/api/commands/workflow.runs"){
    pending=pending.then(async()=>{await processWorkflowRuns(system,app,fixtureRegistry);});
  }
  if(response.statusCode===200&&["/api/commands/import.preview","/api/commands/import.run"].includes(request.url)){
    pending=pending.then(async()=>{await processImportJobs(system,app,fixtureRegistry);});
  }
});
await server.listen({ port: PORT, host: "localhost" });
process.stdout.write(`e2e api on ${ORIGIN}\n`);

async function stop() {
  renderer.close();
  await model.close();
  await outside.close();
  await server.close();
  await pending;
  await Promise.all([app.end(), system.end(), su.end()]);
  await admin.query(`drop database if exists ${DB} with (force)`);
  await admin.end();
  process.exit(0);
}
for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => void stop());
