import { Stack, type StackProps } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import type * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

export interface HostStackProps extends StackProps {
  vpcId: string;
  subnetId: string;
  availabilityZone: string;
  backupBucket: s3.IBucket;
}

/**
 * One EC2 t4g.small (arm64, 2 GiB) in the default VPC, subnet 1c (same AZ as the GPU box), Elastic IP,
 * IMDSv2, SSM (no SSH), SG 80/443 only, encrypted gp3 20 GB. Lightsail variant: only if J0 picks L1/L2.
 * No NAT, no endpoints, no ALB (HANDOVER-aws §3, §4).
 */
export class HostStack extends Stack {
  readonly instanceId: string;

  constructor(scope: Construct, id: string, props: HostStackProps) {
    super(scope, id, props);

    // fromVpcAttributes: no lookup, so `cdk synth` needs no AWS credentials. Never creates a VPC.
    const vpc = ec2.Vpc.fromVpcAttributes(this, "DefaultVpc", {
      vpcId: props.vpcId,
      availabilityZones: [props.availabilityZone],
      publicSubnetIds: [props.subnetId],
    });

    const sg = new ec2.SecurityGroup(this, "HostSg", { vpc, description: "Terr host: 80/443 only", allowAllOutbound: true });
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "HTTP (ACME + redirect)");
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS");

    const role = new iam.Role(this, "HostRole", {
      assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName("AmazonSSMManagedInstanceCore")],
    });
    props.backupBucket.grantReadWrite(role, "pg/*");
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"],
        resources: [this.formatArn({ service: "ssm", resource: "parameter", resourceName: "terr/*" })],
      }),
    );
    // Bedrock permissions (explicit model ARNs, deny global.*) are added after the J0 Bedrock case resolves.

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      "set -euo pipefail",
      "dnf install -y docker",
      "systemctl enable --now docker",
      "mkdir -p /usr/local/lib/docker/cli-plugins",
      "# TODO(A.5): install pinned docker compose plugin + fetch compose bundle; create 2 GB swap",
    );

    const instance = new ec2.Instance(this, "Host", {
      vpc,
      vpcSubnets: { subnets: [ec2.Subnet.fromSubnetAttributes(this, "Subnet1c", { subnetId: props.subnetId, availabilityZone: props.availabilityZone })] },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64 }),
      securityGroup: sg,
      role,
      requireImdsv2: true,
      userData,
      blockDevices: [{ deviceName: "/dev/xvda", volume: ec2.BlockDeviceVolume.ebs(20, { volumeType: ec2.EbsDeviceVolumeType.GP3, encrypted: true }) }],
    });
    this.instanceId = instance.instanceId;

    new ec2.CfnEIP(this, "HostEip", { instanceId: instance.instanceId });
  }
}
