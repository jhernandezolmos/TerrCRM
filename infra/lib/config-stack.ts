import { Stack, type StackProps } from "aws-cdk-lib";
import * as ssm from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";

/**
 * Non-secret parameters only. Secrets (DB passwords, auth/webhook/integration keys) are created
 * outside CDK as SecureString under /terr/* and NEVER appear in CDK or git.
 */
export class ConfigStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    new ssm.StringParameter(this, "PublicUrl", {
      parameterName: "/terr/public-url",
      stringValue: "https://terrcrm.de",
      description: "Public origin of Terr (OAuth issuer).",
    });
    new ssm.StringParameter(this, "Domain", {
      parameterName: "/terr/domain",
      stringValue: "terrcrm.de",
      description: "Primary domain served by Caddy.",
    });
    new ssm.StringParameter(this, "PagesOrigin", {
      parameterName: "/terr/pages-origin",
      stringValue: "https://pages.terrcrm.de",
      description: "Separate static pages site origin.",
    });
  }
}
