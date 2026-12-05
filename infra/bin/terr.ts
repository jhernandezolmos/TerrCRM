/**
 * Terr AWS landing zone (milestone A.5). SYNTH ONLY until Juan's explicit go:
 * no `cdk bootstrap`, no `cdk deploy`, no AWS API calls before A.5 (see CLAUDE.md).
 * Host scenario (E3/E4/L1/L2) is decided in J0 and recorded in docs/decisions.md.
 */
import { App, Tags } from "aws-cdk-lib";
import { CiStack } from "../lib/ci-stack.js";
import { ConfigStack } from "../lib/config-stack.js";
import { DataStack } from "../lib/data-stack.js";
import { GuardStack } from "../lib/guard-stack.js";
import { HostStack } from "../lib/host-stack.js";

const app = new App();
const ctx = (k: string) => String(app.node.tryGetContext(`terr:${k}`) ?? "");
// Account and resource IDs are NOT in git (public repo): they live in infra/cdk.context.json (gitignored).
// Copy infra/cdk.context.example.json and fill it in, or pass -c terr:<key>=<value>.
const missing = ["account", "vpcId", "subnetId"].filter((k) => !ctx(k) || ctx(k).startsWith("<"));
if (missing.length) {
  throw new Error(`missing CDK context ${missing.map((k) => `terr:${k}`).join(", ")}: see infra/cdk.context.example.json`);
}
const region = ctx("region");
if (region !== "eu-central-1") throw new Error("Terr is pinned to eu-central-1");
const env = { account: ctx("account"), region };

const data = new DataStack(app, "TerrData", { env });
new ConfigStack(app, "TerrConfig", { env });
const host = new HostStack(app, "TerrHost", {
  env,
  vpcId: ctx("vpcId"),
  subnetId: ctx("subnetId"),
  availabilityZone: ctx("availabilityZone"),
  backupBucket: data.backupBucket,
});
new GuardStack(app, "TerrGuard", { env, alertEmail: ctx("alertEmail"), instanceId: host.instanceId });
new CiStack(app, "TerrCi", { env, githubRepo: ctx("githubRepo") });

Tags.of(app).add("project", "crm");
Tags.of(app).add("app", "terr");
Tags.of(app).add("env", "prod");
Tags.of(app).add("cost-center", "terr");
