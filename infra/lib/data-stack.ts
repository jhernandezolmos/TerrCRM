import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

export interface TerrEcrRepos {
  api: ecr.Repository;
  worker: ecr.Repository;
  omy: ecr.Repository;
}

/** Private, versioned, SSE, TLS-only backup bucket with lifecycle to Standard-IA + private ECR repos. */
export class DataStack extends Stack {
  readonly backupBucket: s3.Bucket;
  readonly ecrRepos: TerrEcrRepos;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    this.backupBucket = new s3.Bucket(this, "Backups", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { prefix: "pg/", transitions: [{ storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: Duration.days(30) }] },
        { noncurrentVersionExpiration: Duration.days(60) },
      ],
    });

    const mkRepo = (idSuffix: string, repositoryName: string) =>
      new ecr.Repository(this, `Ecr${idSuffix}`, {
        repositoryName,
        imageScanOnPush: false,
        encryption: ecr.RepositoryEncryption.AES_256,
        removalPolicy: RemovalPolicy.RETAIN,
        lifecycleRules: [
          {
            description: "Keep last 5 images to minimize storage cost",
            maxImageCount: 5,
          },
        ],
      });

    this.ecrRepos = {
      api: mkRepo("Api", "terr/api"),
      worker: mkRepo("Worker", "terr/worker"),
      omy: mkRepo("Omy", "terr/omy"),
    };

    new CfnOutput(this, "BackupBucketName", { value: this.backupBucket.bucketName });
    new CfnOutput(this, "EcrApiUri", { value: this.ecrRepos.api.repositoryUri });
    new CfnOutput(this, "EcrWorkerUri", { value: this.ecrRepos.worker.repositoryUri });
    new CfnOutput(this, "EcrOmyUri", { value: this.ecrRepos.omy.repositoryUri });
  }
}
