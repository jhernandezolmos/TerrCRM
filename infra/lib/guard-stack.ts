import { Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as actions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import type { Construct } from "constructs";

export interface GuardStackProps extends StackProps {
  alertEmail: string;
  instanceId: string;
}

/**
 * terr-guard: ALERTS ONLY, filtered to project=crm. NEVER a budget action that stops the Terr host.
 * Existing account budgets and the GPU stop Lambda are NOT touched here.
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
        budgetLimit: { amount: 20, unit: "USD" },
        costFilters: { TagKeyValue: ["user:project$crm"] },
      },
      notificationsWithSubscribers: [notify(50, "ACTUAL"), notify(80, "ACTUAL"), notify(100, "ACTUAL"), notify(100, "FORECASTED")],
    });

    const snsAction = new actions.SnsAction(topic);
    const alarm = (
      name: string,
      metric: cloudwatch.IMetric,
      threshold: number,
      op: cloudwatch.ComparisonOperator,
      treatMissingData: cloudwatch.TreatMissingData,
    ) => {
      const a = new cloudwatch.Alarm(this, name, {
        metric,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: op,
        treatMissingData,
      });
      a.addAlarmAction(snsAction);
      return a;
    };
    const ec2Metric = (metricName: string) =>
      new cloudwatch.Metric({ namespace: "AWS/EC2", metricName, dimensionsMap: { InstanceId: props.instanceId } });

    // NOT_BREACHING on EC2 metrics so scheduled 22:00-08:00 stops do not trigger false alarms.
    alarm("StatusCheck", ec2Metric("StatusCheckFailed"), 1, cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, cloudwatch.TreatMissingData.NOT_BREACHING);
    alarm("CpuCredits", ec2Metric("CPUCreditBalance"), 20, cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD, cloudwatch.TreatMissingData.NOT_BREACHING);
    alarm("Disk", new cloudwatch.Metric({ namespace: "Terr", metricName: "DiskUsedPercent" }), 80, cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD, cloudwatch.TreatMissingData.NOT_BREACHING);

    // Nightly jobs publish 1 only when they succeed (scripts/backup.sh), so silence IS the failure: a failed or skipped
    // run, a stopped host and a lost metric all alarm. 26 empty hours allow for one daily run plus the DST change;
    // CloudWatch looks back a few periods more, so the email comes a few hours after that (D51).
    const nightly = (name: string, metricName: string, alarmDescription: string) =>
      new cloudwatch.Alarm(this, name, {
        alarmDescription,
        metric: new cloudwatch.Metric({ namespace: "Terr", metricName, statistic: "Sum", period: Duration.hours(1) }),
        threshold: 1,
        evaluationPeriods: 26,
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      }).addAlarmAction(snsAction);
    nightly("BackupMissing", "BackupSucceeded", "No successful Terr backup to S3 for over 26 hours. On the host: journalctl -u terr-backup");
    nightly("AuditNotVerified", "AuditVerified", "Terr audit chain broken or not checked for over 26 hours. On the host: journalctl -u terr-backup");
  }
}
