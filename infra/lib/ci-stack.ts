import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import type { TerrEcrRepos } from "./data-stack.js";

export interface CiStackProps extends StackProps {
  /** "owner/repo"; empty until the GitHub repo exists. */
  githubRepo: string;
  ecrRepos: TerrEcrRepos;
  instanceId: string;
}

/** GitHub Actions OIDC: no long-lived keys. Deploy role only from the protected `prod` environment. */
export class CiStack extends Stack {
  constructor(scope: Construct, id: string, props: CiStackProps) {
    super(scope, id, props);
    if (!props.githubRepo) return;

    const provider = new iam.OpenIdConnectProvider(this, "GithubOidc", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });
    const deployRole = new iam.Role(this, "DeployRole", {
      roleName: "terr-github-deploy",
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": `repo:${props.githubRepo}:environment:prod`,
        },
      }),
      description: "ECR push + SSM SendCommand to the Terr host (prod environment only)",
    });

    props.ecrRepos.api.grantPullPush(deployRole);
    props.ecrRepos.worker.grantPullPush(deployRole);
    props.ecrRepos.omy.grantPullPush(deployRole);

    deployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:SendCommand"],
        resources: [
          this.formatArn({ service: "ec2", resource: "instance", resourceName: props.instanceId }),
          `arn:aws:ssm:${this.region}::document/AWS-RunShellScript`,
        ],
      }),
    );
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetCommandInvocation"],
        resources: ["*"],
      }),
    );

    new CfnOutput(this, "DeployRoleArn", { value: deployRole.roleArn });
  }
}
