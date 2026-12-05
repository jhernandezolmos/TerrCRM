import { Stack, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export interface CiStackProps extends StackProps {
  /** "owner/repo"; empty until the GitHub repo exists. */
  githubRepo: string;
}

/** GitHub Actions OIDC: no long-lived keys. Deploy role only from the protected `prod` environment. */
export class CiStack extends Stack {
  constructor(scope: Construct, id: string, props: CiStackProps) {
    super(scope, id, props);
    if (!props.githubRepo) return; // nothing to create until the repo is known

    const provider = new iam.OpenIdConnectProvider(this, "GithubOidc", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });
    new iam.Role(this, "DeployRole", {
      roleName: "terr-github-deploy",
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": `repo:${props.githubRepo}:environment:prod`,
        },
      }),
      description: "SSM SendCommand to the Terr host (document allow-list added in A.5)",
    });
  }
}
