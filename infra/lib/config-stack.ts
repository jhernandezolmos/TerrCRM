import { Stack, type StackProps } from "aws-cdk-lib";
import * as ssm from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";

/**
 * Non-secret parameters only. Secrets (DB passwords, webhook keys, Bedrock/Mistral keys) are created
 * by hand as SecureString under /terr/* and NEVER appear in CDK or git.
 */
export class ConfigStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    new ssm.StringParameter(this, "PublicUrl", {
      parameterName: "/terr/public-url",
      stringValue: "UNSET-decide-domain-in-J0",
      description: "Public origin of Terr (OAuth issuer). Set after J0 domain decision.",
    });
  }
}
