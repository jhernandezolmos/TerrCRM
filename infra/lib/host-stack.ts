import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import type * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import type { TerrEcrRepos } from "./data-stack.js";

export interface HostStackProps extends StackProps {
  vpcId: string;
  subnetId: string;
  availabilityZone: string;
  /** The AMI the live host runs. Pinned: a different value replaces the host. */
  amiId: string;
  backupBucket: s3.IBucket;
  ecrRepos: TerrEcrRepos;
}

const COMPOSE_VERSION = "v5.8.1";
const COMPOSE_SHA256_AARCH64 = "e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce";

/**
 * One EC2 t4g.small (arm64, 2 GiB) in the default VPC, subnet 1c, standard CPU credit mode,
 * Elastic IP, IMDSv2, SSM (no SSH), SG 80/443 only, encrypted gp3 20 GB, 2 GB swap,
 * EventBridge Scheduler 08:00-22:00 Europe/Madrid, daily backup timer 21:30 Europe/Madrid.
 *
 * Postgres lives on the root volume, so a replaced host starts EMPTY (D51). The AMI is pinned; if the host is replaced
 * or removed from the stack anyway, the old instance and its volume are kept, not deleted.
 */
export class HostStack extends Stack {
  readonly instanceId: string;
  readonly elasticIp: string;

  constructor(scope: Construct, id: string, props: HostStackProps) {
    super(scope, id, { terminationProtection: true, ...props });

    const vpc = ec2.Vpc.fromVpcAttributes(this, "DefaultVpc", {
      vpcId: props.vpcId,
      availabilityZones: [props.availabilityZone],
      publicSubnetIds: [props.subnetId],
    });

    const sg = new ec2.SecurityGroup(this, "HostSg", {
      vpc,
      description: "Terr host: 80/443 only",
      allowAllOutbound: true,
    });
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "HTTP (ACME + redirect)");
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS");

    const role = new iam.Role(this, "HostRole", {
      assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName("AmazonSSMManagedInstanceCore")],
    });
    props.backupBucket.grantReadWrite(role, "pg/*");
    props.backupBucket.grantRead(role, "bundle/*");
    props.ecrRepos.api.grantPull(role);
    props.ecrRepos.worker.grantPull(role);
    props.ecrRepos.omy.grantPull(role);

    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"],
        resources: [
          this.formatArn({ service: "ssm", resource: "parameter", resourceName: "terr" }),
          this.formatArn({ service: "ssm", resource: "parameter", resourceName: "terr/*" }),
        ],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["cloudwatch:PutMetricData"],
        resources: ["*"],
        conditions: { StringEquals: { "cloudwatch:namespace": "Terr" } },
      }),
    );

    const bucketName = props.backupBucket.bucketName;
    const region = this.region;
    const registry = `${this.account}.dkr.ecr.${this.region}.amazonaws.com`;

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      "set -euo pipefail",
      "exec > >(tee /var/log/terr-userdata.log | logger -t terr-userdata) 2>&1",
      "",
      "# 1. Timezone Europe/Madrid (handles CET/CEST DST for systemd backup timer)",
      "timedatectl set-timezone Europe/Madrid || true",
      "",
      "# 2. 2 GB persistent swap",
      "if [ ! -f /swapfile ]; then",
      "  fallocate -l 2G /swapfile",
      "  chmod 600 /swapfile",
      "  mkswap /swapfile",
      "  swapon /swapfile",
      "  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab",
      "fi",
      "sysctl -w vm.swappiness=20 || true",
      "echo 'vm.swappiness=20' > /etc/sysctl.d/99-terr-swap.conf",
      "",
      "# 3. Install Docker + jq + pinned Docker Compose plugin",
      "dnf install -y docker jq",
      "systemctl enable --now docker",
      "mkdir -p /usr/local/lib/docker/cli-plugins",
      `COMPOSE_URL="https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-aarch64"`,
      "curl -fsSL \"$COMPOSE_URL\" -o /usr/local/lib/docker/cli-plugins/docker-compose",
      `echo "${COMPOSE_SHA256_AARCH64}  /usr/local/lib/docker/cli-plugins/docker-compose" | sha256sum -c -`,
      "chmod 0755 /usr/local/lib/docker/cli-plugins/docker-compose",
      "docker compose version",
      "",
      "# 4. Prepare /opt/terr and helper scripts",
      "mkdir -p /opt/terr/backups",
      "chmod 0750 /opt/terr",
      "chmod 0700 /opt/terr/backups",
      "",
      "cat > /etc/terr-host.env <<'HOSTENV'",
      `TERR_AWS_REGION=${region}`,
      `TERR_BACKUP_S3_BUCKET=${bucketName}`,
      `TERR_REGISTRY=${registry}`,
      "HOSTENV",
      "chmod 0644 /etc/terr-host.env",
      "",
      "cat > /usr/local/bin/terr-fetch-bundle.sh <<'FETCHSH'",
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "source /etc/terr-host.env",
      "aws s3 sync \"s3://$TERR_BACKUP_S3_BUCKET/bundle/\" /opt/terr/ --region \"$TERR_AWS_REGION\" --exact-timestamps",
      "chmod +x /opt/terr/scripts/*.sh /opt/terr/docker/postgres/initdb/*.sh 2>/dev/null || true",
      "FETCHSH",
      "chmod 0755 /usr/local/bin/terr-fetch-bundle.sh",
      "",
      "cat > /usr/local/bin/terr-sync-env.sh <<'SYNCSH'",
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "umask 077",
      "source /etc/terr-host.env",
      "JSON=$(aws ssm get-parameters-by-path --path /terr --recursive --with-decryption --region \"$TERR_AWS_REGION\" --output json)",
      "get_param() {",
      "  local name=\"$1\"",
      "  printf '%s' \"$JSON\" | jq -r --arg n \"$name\" '.Parameters[] | select(.Name == $n) | .Value' | head -n 1",
      "}",
      "TERR_DOMAIN=$(get_param /terr/domain)",
      "TERR_PUBLIC_URL=$(get_param /terr/public-url)",
      "TERR_PAGES_ORIGIN=$(get_param /terr/pages-origin)",
      "POSTGRES_SUPERUSER_PASSWORD=$(get_param /terr/postgres-superuser-password)",
      "TERR_OWNER_PASSWORD=$(get_param /terr/owner-password)",
      "TERR_APP_PASSWORD=$(get_param /terr/app-password)",
      "TERR_SYSTEM_PASSWORD=$(get_param /terr/system-password)",
      "TERR_AUTH_KEY=$(get_param /terr/auth-key)",
      "TERR_WEBHOOK_KEY=$(get_param /terr/webhook-key)",
      "TERR_INTEGRATION_KEY=$(get_param /terr/integration-key)",
      "TMP=$(mktemp /opt/terr/.env.XXXXXX)",
      "cat > \"$TMP\" <<EOF",
      "TERR_REGISTRY=${TERR_REGISTRY}",
      "TERR_DOMAIN=${TERR_DOMAIN}",
      "TERR_PUBLIC_URL=${TERR_PUBLIC_URL}",
      "TERR_PAGES_ORIGIN=${TERR_PAGES_ORIGIN}",
      "TERR_LLM_BACKEND=mock",
      "TERR_BACKUP_S3_BUCKET=${TERR_BACKUP_S3_BUCKET}",
      "TERR_AWS_REGION=${TERR_AWS_REGION}",
      "POSTGRES_SUPERUSER_PASSWORD=${POSTGRES_SUPERUSER_PASSWORD}",
      "TERR_OWNER_PASSWORD=${TERR_OWNER_PASSWORD}",
      "TERR_APP_PASSWORD=${TERR_APP_PASSWORD}",
      "TERR_SYSTEM_PASSWORD=${TERR_SYSTEM_PASSWORD}",
      "TERR_OWNER_DATABASE_URL=postgres://terr_owner:${TERR_OWNER_PASSWORD}@postgres:5432/terr",
      "TERR_APP_DATABASE_URL=postgres://terr_app:${TERR_APP_PASSWORD}@postgres:5432/terr",
      "TERR_DATABASE_URL=postgres://terr_app:${TERR_APP_PASSWORD}@postgres:5432/terr",
      "TERR_SYSTEM_DATABASE_URL=postgres://terr_system:${TERR_SYSTEM_PASSWORD}@postgres:5432/terr",
      "TERR_AUTH_KEY=${TERR_AUTH_KEY}",
      "TERR_WEBHOOK_KEY=${TERR_WEBHOOK_KEY}",
      "TERR_INTEGRATION_KEY=${TERR_INTEGRATION_KEY}",
      "EOF",
      "chmod 600 \"$TMP\"",
      "mv -f \"$TMP\" /opt/terr/.env",
      "SYNCSH",
      "chmod 0750 /usr/local/bin/terr-sync-env.sh",
      "",
      "cat > /usr/local/bin/terr-start.sh <<'STARTSH'",
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "source /etc/terr-host.env",
      "/usr/local/bin/terr-fetch-bundle.sh",
      "/usr/local/bin/terr-sync-env.sh",
      "aws ecr get-login-password --region \"$TERR_AWS_REGION\" | docker login --username AWS --password-stdin \"$TERR_REGISTRY\"",
      "cd /opt/terr",
      "docker compose -f /opt/terr/compose.prod.yaml pull --quiet",
      "docker compose -f /opt/terr/compose.prod.yaml up -d --remove-orphans",
      "STARTSH",
      "chmod 0755 /usr/local/bin/terr-start.sh",
      "",
      "# 5. Systemd service for Terr Compose stack on boot",
      "cat > /etc/systemd/system/terr.service <<'UNIT'",
      "[Unit]",
      "Description=Terr CRM Docker Compose Stack",
      "After=docker.service network-online.target",
      "Wants=network-online.target",
      "Requires=docker.service",
      "",
      "[Service]",
      "Type=oneshot",
      "RemainAfterExit=yes",
      "WorkingDirectory=/opt/terr",
      "ExecStart=/usr/local/bin/terr-start.sh",
      "ExecStop=/usr/bin/docker compose -f /opt/terr/compose.prod.yaml down",
      "TimeoutStartSec=300",
      "",
      "[Install]",
      "WantedBy=multi-user.target",
      "UNIT",
      "",
      "# 6. Systemd timer for daily backup at 21:30 Europe/Madrid (before 22:00 stop)",
      "cat > /etc/systemd/system/terr-backup.service <<'BUNIT'",
      "[Unit]",
      "Description=Terr CRM Nightly Postgres Backup to S3",
      "After=terr.service",
      "",
      "[Service]",
      "Type=oneshot",
      "WorkingDirectory=/opt/terr",
      "EnvironmentFile=/etc/terr-host.env",
      "Environment=TERR_BACKUP_DIR=/opt/terr/backups",
      "Environment=TERR_COMPOSE_FILE=/opt/terr/compose.prod.yaml",
      "ExecStart=/opt/terr/scripts/backup.sh",
      "BUNIT",
      "",
      "cat > /etc/systemd/system/terr-backup.timer <<'BTIMER'",
      "[Unit]",
      "Description=Run Terr CRM backup daily at 21:30 Europe/Madrid",
      "",
      "[Timer]",
      "OnCalendar=*-*-* 21:30:00",
      "Persistent=false",
      "Unit=terr-backup.service",
      "",
      "[Install]",
      "WantedBy=timers.target",
      "BTIMER",
      "",
      "systemctl daemon-reload",
      "systemctl enable --now terr.service",
      "systemctl enable --now terr-backup.timer",
    );

    const instance = new ec2.Instance(this, "Host", {
      vpc,
      vpcSubnets: {
        subnets: [
          ec2.Subnet.fromSubnetAttributes(this, "Subnet1c", {
            subnetId: props.subnetId,
            availabilityZone: props.availabilityZone,
          }),
        ],
      },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      machineImage: ec2.MachineImage.genericLinux({ [this.region]: props.amiId }),
      creditSpecification: ec2.CpuCredits.STANDARD,
      securityGroup: sg,
      role,
      requireImdsv2: true,
      userData,
      disableApiTermination: true,
      blockDevices: [
        {
          deviceName: "/dev/xvda",
          volume: ec2.BlockDeviceVolume.ebs(20, {
            volumeType: ec2.EbsDeviceVolumeType.GP3,
            encrypted: true,
            deleteOnTermination: false,
          }),
        },
      ],
    });
    instance.applyRemovalPolicy(RemovalPolicy.RETAIN); // DeletionPolicy + UpdateReplacePolicy
    this.instanceId = instance.instanceId;

    const eip = new ec2.CfnEIP(this, "HostEip", { instanceId: instance.instanceId });
    this.elasticIp = eip.attrPublicIp;

    // EventBridge Scheduler: start 08:00, stop 22:00 Europe/Madrid (automatic CET/CEST DST)
    const schedulerRole = new iam.Role(this, "SchedulerRole", {
      assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
      description: "Start/stop Terr EC2 instance on 08:00-22:00 Europe/Madrid schedule",
    });
    schedulerRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ec2:StartInstances", "ec2:StopInstances"],
        resources: [this.formatArn({ service: "ec2", resource: "instance", resourceName: instance.instanceId })],
      }),
    );

    new scheduler.CfnSchedule(this, "StartSchedule", {
      name: "terr-ec2-start-0800",
      description: "Start Terr CRM EC2 instance daily at 08:00 Europe/Madrid",
      scheduleExpression: "cron(0 8 * * ? *)",
      scheduleExpressionTimezone: "Europe/Madrid",
      flexibleTimeWindow: { mode: "OFF" },
      state: "ENABLED",
      target: {
        arn: "arn:aws:scheduler:::aws-sdk:ec2:startInstances",
        roleArn: schedulerRole.roleArn,
        input: JSON.stringify({ InstanceIds: [instance.instanceId] }),
      },
    });

    new scheduler.CfnSchedule(this, "StopSchedule", {
      name: "terr-ec2-stop-2200",
      description: "Stop Terr CRM EC2 instance daily at 22:00 Europe/Madrid",
      scheduleExpression: "cron(0 22 * * ? *)",
      scheduleExpressionTimezone: "Europe/Madrid",
      flexibleTimeWindow: { mode: "OFF" },
      state: "ENABLED",
      target: {
        arn: "arn:aws:scheduler:::aws-sdk:ec2:stopInstances",
        roleArn: schedulerRole.roleArn,
        input: JSON.stringify({ InstanceIds: [instance.instanceId] }),
      },
    });

    new CfnOutput(this, "InstanceId", { value: instance.instanceId });
    new CfnOutput(this, "ElasticIp", { value: eip.attrPublicIp });
    new CfnOutput(this, "SecurityGroupId", { value: sg.securityGroupId });
  }
}
