---
name: aws-cost-guardrails
description: Spend discipline on a small AWS budget - no resources without explicit go, verified list prices only, no fixed-cost services by default, tagging, budgets as alerts, monthly cost report. Use before any AWS change, IaC addition or cost estimate.
---
# AWS cost guardrails

## Go / no-go
- Creating, changing or deploying any AWS resource, `cdk bootstrap`/`deploy`, or any API call that costs money needs the owner's explicit go for that step. Without it: write the IaC, run `cdk synth`/`cdk diff` locally, and stop.
- Never touch resources the task didn't name (other projects' instances, budgets, Lambdas).

## Default exclusions (each is a fixed monthly cost)
NAT gateway, interface VPC endpoints, ALB/NLB, RDS/Aurora, Fargate/EKS, WAF, Secrets Manager (use SSM Parameter Store SecureString), customer-managed KMS keys, multi-AZ. Propose one only with its monthly price and the owner's approval.

## Prices
- Use list prices from the AWS Price List or pricing pages, with the date read. Show the arithmetic (730 h/month). Unknown means NOT VERIFIED, no number.
- Idle costs count: stopped instances still pay for EBS; unattached public IPv4 is billed; snapshots are billed per GB-month.

## Guards
- Tag everything (`project`, `env`, `cost-center`) and activate cost-allocation tags.
- Budgets are alerts. Budgets data lags hours, so it is not a hard cap: add in-app limits (token budgets with a hard stop, GPU-hour caps) and CloudWatch alarms.
- Never attach a budget action that stops a production host; stop actions only for explicitly named, disposable resources.
- Keep a monthly `docs/cost-report.md`; any projected increase means stop and ask.

## Credits
- Promotional credits don't cover Marketplace charges (e.g. third-party models billed via Marketplace) or domain registration. Check Billing → Credits → Applicable products before relying on them.
