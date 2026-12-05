import { Stack, type StackProps } from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import type { Construct } from "constructs";

export interface GuardStackProps extends StackProps {
  alertEmail: string;
  instanceId: string;
}

/**
 * terr-guard: ALERTS ONLY, filtered to project=crm. NEVER a budget action that stops the Terr host.
 * Existing account budgets (qwen-gross-guard, max-10-usd, qwen-net-guard) and the GPU stop Lambda
 * are NOT touched here; re-scoping them needs Juan's approval (HANDOVER-aws §9.1).
 */
export class GuardStack extends Stack {
  constructor(scope: Construct, id: string, props: GuardStackProps) {
    super(scope, id, props);
    const topic = new sns.Topic(this, "Alerts");
    if (props.alertEmail) topic.addSubscription(new subs.EmailSubscription(props.alertEmail));

    const notify = (threshold: number, type: "ACTUAL" | "FORECASTED") => ({
      notification: { comparisonOperator: "GREATER_THAN", notificationType: type, threshold, thresholdType: "PERCENTAGE" },
      subscribers: props.alertEmail ? [{ subscriptionType: "EMAIL", address: props.alertEmail }] : [],
    });
    new budgets.CfnBudget(this, "TerrGuard", {
      budget: {
        budgetName: "terr-guard",
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: { amount: 22, unit: "USD" }, // placeholder: set from the J0 scenario
        costFilters: { TagKeyValue: ["user:project$crm"] },
      },
      notificationsWithSubscribers: [notify(50, "ACTUAL"), notify(80, "ACTUAL"), notify(100, "ACTUAL"), notify(100, "FORECASTED")],
    });

    const alarm = (name: string, metric: cloudwatch.IMetric, threshold: number, op: cloudwatch.ComparisonOperator) =>
      new cloudwatch.Alarm(this, name, { metric, threshold, evaluationPeriods: 1, comparisonOperator: op, treatMissingData: cloudwatch.TreatMissingData.BREACHING });
    const ec2Metric = (metricName: string) =>
      new cloudwatch.Metric({ namespace: "AWS/EC2", metricName, dimensionsMap: { InstanceId: props.instanceId } });

    alarm("StatusCheck", ec2Metric("StatusCheckFailed"), 1, cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD);
    alarm("CpuCredits", ec2Metric("CPUCreditBalance"), 20, cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD);
    // Custom metrics pushed by host scripts: Terr/BackupAgeHours, Terr/AuditVerifyFailed, Terr/DiskUsedPercent.
    alarm("BackupAge", new cloudwatch.Metric({ namespace: "Terr", metricName: "BackupAgeHours" }), 26, cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD);
    alarm("AuditVerify", new cloudwatch.Metric({ namespace: "Terr", metricName: "AuditVerifyFailed" }), 1, cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD);
    alarm("Disk", new cloudwatch.Metric({ namespace: "Terr", metricName: "DiskUsedPercent" }), 80, cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD);
  }
}
