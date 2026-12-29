/** What protects the host's data and what raises an alarm (D51). Synthesised templates only: no AWS calls. */
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { DataStack } from "../lib/data-stack.js";
import { GuardStack } from "../lib/guard-stack.js";
import { HostStack } from "../lib/host-stack.js";

const AMI = "ami-00000000000000000";
let hostStack: HostStack;
let host: Template;
let guard: Template;

beforeAll(() => {
  const app = new App();
  const env = { account: "000000000000", region: "eu-central-1" };
  const data = new DataStack(app, "TerrData", { env });
  hostStack = new HostStack(app, "TerrHost", {
    env,
    vpcId: "vpc-00000000000000000",
    subnetId: "subnet-00000000000000000",
    availabilityZone: "eu-central-1c",
    amiId: AMI,
    backupBucket: data.backupBucket,
    ecrRepos: data.ecrRepos,
  });
  const guardStack = new GuardStack(app, "TerrGuard", { env, alertEmail: "alerts@example.com", instanceId: "i-00000000000000000" });
  host = Template.fromStack(hostStack);
  guard = Template.fromStack(guardStack);
}, 60_000);

describe("host data", () => {
  it("pins the AMI, so a deploy cannot pick a newer one and replace the host", () => {
    host.hasResourceProperties("AWS::EC2::Instance", { ImageId: AMI });
  });

  it("keeps the instance and its volume if the host is replaced, removed or terminated", () => {
    host.hasResource("AWS::EC2::Instance", {
      DeletionPolicy: "Retain",
      UpdateReplacePolicy: "Retain",
      Properties: {
        DisableApiTermination: true,
        BlockDeviceMappings: [{ DeviceName: "/dev/xvda", Ebs: Match.objectLike({ DeleteOnTermination: false, Encrypted: true }) }],
      },
    });
    expect(hostStack.terminationProtection).toBe(true);
  });
});

describe("alarms", () => {
  it.each(["BackupSucceeded", "AuditVerified"])("treats a missing %s as a failure and notifies", (MetricName) => {
    guard.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "Terr",
      MetricName,
      Statistic: "Sum",
      Period: 3600,
      EvaluationPeriods: 26,
      Threshold: 1,
      ComparisonOperator: "LessThanThreshold",
      TreatMissingData: "breaching",
      AlarmActions: [Match.anyValue()],
    });
  });
});
