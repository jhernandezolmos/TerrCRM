# HANDOVER (AWS variant): own agent-native CRM core ("crm-core" + "crm-agents" + remote MCP server) on AWS eu-central-1, inside a $30/month budget and the remaining credits

Status date: **2026-12-05**. Author: Grok Bot, for Juan Hernández Olmos. Audience: a coding agent that will build this repo.
History: v1 Twenty + agents → v2 right-sized → v3 own core (Node) → Rust+Azure variant → **this file: Juan decided "Vamos a usar AWS y los creditos que tenemos"** (2026-12-05). The Node plan (`HANDOVER.md`, `PROMPT.md`) and the Rust+Azure variant (`HANDOVER-rust-azure.md`, `PROMPT-rust-azure.md`) stay untouched. **Both stack variants (Node/TypeScript and Rust) are kept; §11 recommends one for AWS.**

**Normative references.** The **domain design is identical** and stays in `HANDOVER.md`: §6 (tenancy/RLS, RBAC, tables, custom fields, audit, outbox), §7 (command layer, proposals), §8 (remote MCP server: tools, OAuth, governance, client setup, test matrix S1-S11), §10 (GDPR + the MCP exception). For the Rust variant, the Rust specifics (crates, rmcp, Rauthy, `cargo-deny`, Dockerfile) are in `HANDOVER-rust-azure.md` §2-§4, §8, §9.1; **its Azure sections do not apply**. **This file replaces hosting, Docker/Compose deployment details, IaC, CI/CD, secrets, backups, LLM routing, cost control and the milestones' wording.**

Every price, version, region and policy below was read on 2026-12-05 from the AWS Price List bulk files (`pricing.us-east-1.amazonaws.com/offers/...`, region eu-central-1, publication dates 2026-11-13 to 2026-12-04), AWS docs and vendor pages (sources in `research/SOURCES.md`). **USD, list prices, 730 h/month unless stated; arithmetic is mine and labelled.** Things I could not verify are marked **NOT VERIFIED** and carry no number. I did not touch AWS and did not contact the AWS agent.

**Update 2026-12-05 evening:** integrated the AWS agent's read-only answers (19:58 CET; reported, not verified by me: account/credits, GPU box and its 130 GB volume, default VPC/subnet 1c, Bedrock unusable, account-wide budgets, no Route 53) and the reverse-engineering findings (§15). Costs recomputed: **EC2 + the GPU volume as-is is over $30** (§3.3, §9.2). The Spanish end-to-end plan for Juan is `PLAN-COMPLETO-aws.md`.

---------------------------------------------------------------------

## 0. TL;DR decisions

1. **Same product, same domain** (own core, forced-RLS Postgres, one command layer, `AgentProposal` approvals with human-only approval, hash-chained audit, outbox + signed webhooks, remote MCP in the MVP, GDPR, permissive licences only).
2. **Host: one always-on EC2 `t4g.small` (Graviton, 2 GiB) in eu-central-1c (default VPC `<DEFAULT_VPC_ID>`, subnet `<SUBNET_ID_1C>`, the GPU box's AZ) running Docker Compose** (Caddy + api + worker + Postgres 18 with pgvector). CRM fixed ≈ **$21.0/month** with external DNS (§3.1). **But the GPU box's 130 GB gp3 volume costs ≈ $12.4/month even while stopped, so EC2 + the GPU volume as-is ≈ $33.4/month fixed: over the $30 cap with zero tokens and zero GPU hours** (§3.3, §9.2). EC2 fits only if the GPU volume is snapshotted and shrunk/deleted; otherwise **Lightsail 2 GB (≈ $13.5 fixed)** is the only option under $30, or Juan raises the budget. **RDS is rejected** (over budget; `db.t4g` does not support PostgreSQL 18).
3. **Self-hosted Postgres 18 + pgvector 0.8.7 on the same host**, nightly `pg_dump` + WAL archiving to **S3** (≈ $0.25-0.5/month), tested restore. Secrets in **SSM Parameter Store (SecureString, $0)**, not Secrets Manager ($0.40/secret/month).
4. **TLS with Caddy** (automatic Let's Encrypt, public 443, as Claude/Copilot connectors need). No load balancer, no NAT gateway, no VPC endpoints (each is a fixed monthly cost).
5. **Models:** **Bedrock is unusable today** (account verification incomplete, no support case filed; Claude invoke = AccessDenied; Nova Lite daily token quota = 0, not adjustable; EU inference profiles visible but unusable: reported by the AWS agent 2026-12-05 19:58 CET). **Day-1 interim:** MockProvider (CI) + Ollama (dev); **Mistral EU API for interactive agents only with Juan's OK + DPA** (separate vendor bill, not AWS credits); **Qwen GPU as an on-demand batch worker after Juan's §6 approval**. **Juan opens the Bedrock verification support case himself** (§5.5); after verification, **Nova Lite/Micro become primary (credit-eligible per the AWS agent)**, Qwen3 32B optional. Claude on Bedrock is Marketplace-billed and most likely **not** credit-covered. Agent runtime is **queue-tolerant** (as in `HANDOVER-rust-azure.md` §7.3).
6. **IaC = AWS CDK (TypeScript, Apache-2.0)**; **CI/CD = GitHub Actions with OIDC** (`aws-actions/configure-aws-credentials` v6, no long-lived keys); deploys through **SSM Run Command** (no SSH port).
7. **Cost guards in layers:** AWS Budgets (2 action-enabled budgets are free), CloudWatch alarms, **in-app token budgets with hard stop**, GPU idle-stop (already in place). **Budgets data lags (updated up to 3×/day), so Budgets alone cannot guarantee a hard $30 cap**: the in-app and instance-level guards matter.
8. **Credits:** ≈ **$152** left of $180 Free Tier promotional credits ($100 signup valid 2026-11-01 → 2027-11-01 + 4 × $20 activity credits; $28.19 used in November; account is on the **PAID plan**). Runway **≈ 4.3-7.2 months** depending on the scenario (§9.3), and the GPU volume already burns ≈ $12.4/month of it. Credits exclude Marketplace.
9. **Stack recommendation for AWS: Node/TypeScript** (§11), Rust kept as the alternative. Domain design, tests and MCP behaviour are the same either way.

---------------------------------------------------------------------

## 1. Constraints (from Juan's AWS side, 2026-12-05) and goals

- **Budget:** $30/month AWS limit with guards that auto-stop the GPU at 100%. ~$152 credits left, expiring ~Nov 2027. Region **eu-central-1**. Account in a verification state: **Bedrock blocked until the account is verified.**
- **Qwen server:** Qwen 35B-A3B MoE 2-bit GGUF on llama.cpp `llama-server`, API alias `qwen3.8-27b-uncensored`, 409,600-token context, **single slot**, ~55-65 tok/s (28 tok/s at 150K context), **g6.xlarge** (L4 24 GB) **$1.0064/h** (price list), started on demand, stops after 30 min idle and 4 h after boot, public IP changes, Bearer key, bound to localhost, **reachable only through an SSH tunnel**. **No public endpoint** (Juan, 4 Dec). Tool calling works; reasoning in `reasoning_content`; no vision yet. 24/7 would cost ~$700+/month (agrees with 730 h × $1.0064 ≈ $735).
- **Goals:** an always-on CRM, MCP-reachable from Claude/Copilot (public HTTPS 443 for the CRM itself), well under $30/month including a few GPU hours and tokens; everything reproducible with IaC; nothing secret in git.
- **Non-goals (MVP):** same as `HANDOVER.md` §1, plus: no ALB/NAT/PrivateLink/EKS/ECS-Fargate/RDS/Aurora, no multi-AZ, no WAF in the MVP (each is a fixed monthly cost or over budget).
- **Account facts (reported read-only by the AWS agent, 2026-12-05 19:58 CET; not verified by me):** account `<AWS_ACCOUNT_ID>`, **PAID plan**; credits $180 Free Tier promotional ($100 signup 2026-11-01 → 2027-11-01 + 4 × $20 activity; activity-credit expiry NOT VERIFIED), $28.19 used in Nov → ≈ $152 left; credits exclude Marketplace (Claude on Bedrock most likely not covered; Nova eligible); **Juan must check *Applicable products* in Billing himself**. December spend so far $5.84 gross. Route 53: no hosted zones or domains; Juan owns `padel24seven.de` outside AWS.

---------------------------------------------------------------------

## 2. Honest scope and budget reality

- Product scope and tripwires: as `HANDOVER.md` §2 (and `HANDOVER-rust-azure.md` §1 for Rust).
- **A $30 cap does not fit the current account as-is.** CRM fixed ≈ $21.0 (EC2) or ≈ $13.5 (Lightsail), **plus the GPU volume ≈ $12.4 that is already billed every month**: EC2 ≈ $33.4 before any GPU hour or token. The GPU hours are the next dangerous line ($1.0064/h). See §3.3 for the options (snapshot/shrink the GPU volume, Lightsail, or a higher budget with Juan's approval).
- **Known fixed cost: the Qwen box's EBS volume.** `<GPU_INSTANCE_ID>` (g6.xlarge, stopped) has **one 130 GB gp3 volume ≈ $12.4/month (130 × $0.0952) even while stopped**, no Elastic IP (new public IP on every start) and **no own AMIs or snapshots (no backup)**. This line alone eats 41% of the $30 cap: see §3.3 options.
- **Before building on AWS, spend nothing:** develop with local Compose (Postgres, MockProvider, Ollama). AWS spend starts at Milestone A.5 (landing zone), not before.
- Credits are not cash: eligible services only (§9).

---------------------------------------------------------------------

## 3. Always-on hosting: cheap options compared (eu-central-1, verified list prices)

| Option | Specs | Verified price | Notes |
|---|---|---|---|
| **EC2 `t4g.nano / micro / small / medium / large`** (Graviton2, arm64, Linux on-demand) | 0.5 / 1 / 2 / 4 / 8 GiB, 2 vCPU each | $0.0048 / $0.0096 / **$0.0192** / $0.0384 / $0.0768 per h → ≈ $3.5 / $7.0 / **$14.0** / $28.0 / $56.1 per month | **t4g.small** is the smallest size I trust for Postgres + app + Caddy (§4). micro (1 GiB) is too small for that stack. Burstable CPU credits: fine for a small team, watch CPU-credit balance. |
| EBS gp3 | per GB-month | **$0.0952** (20 GB = $1.90; 30 GB = $2.86) | gp3 snapshots **$0.054/GB-month**. |
| Public IPv4 (in use) | per address | **$0.005/h = $3.65/month** | Needed for public 443. Idle (unattached) address is charged the same rate. |
| Regional data transfer between AZs | per GB | **$0.010** (in/out/between AZs) | Same-AZ private traffic is the design target (§6). |
| **Lightsail Linux bundles** (public IPv4 included) | 0.5 GB $5, 1 GB $7, **2 GB $12 (2 vCPU, 60 GB SSD, 3 TB transfer)**, 4 GB $24 (2 vCPU, 80 GB, 4 TB), 8 GB $44 (pricing page); price list hourly: 2 GB $0.01612/h, 4 GB $0.03225/h | See left | Cheapest always-on. **Lightsail instances cannot be assigned an IAM role** (use IAM-user keys, AWS re:Post/docs) and have no SSM deploy path I verified; private access to EC2 resources needs **Lightsail VPC peering with the default VPC** (documented). Architecture/CPU generation of bundles: **NOT VERIFIED** (the pricing page does not say). |
| **RDS PostgreSQL** | `db.t4g.micro` Single-AZ **$0.019/h** (≈ $13.9/mo, 1 GiB), `db.t4g.small` **$0.037/h** (≈ $27.0/mo, 2 GiB); gp3 storage **$0.137/GB-month** (20 GB = $2.74); backup storage beyond the free allowance $0.103/GB-month | See left | **`db.t4g` supports only PostgreSQL ≤ 17 (docs), not 18.** pgvector on RDS PG 18.7 is 0.8.6. RDS micro alone is ≈ $16.6/month and you still need a compute host (≥ $13.5): **total > $30. Rejected.** Aurora Serverless v2 is $0.07 per ACU-hour (1 ACU always on ≈ $51/month, arithmetic). |
| **Self-hosted Postgres on the app host** | Docker `pgvector/pgvector:pg18` (multi-arch: **amd64 and arm64** verified on Docker Hub) | $0 marginal | You own backups, patching, restore drills (§3.2). PG 18.7 / pgvector 0.8.7 as in the Node plan. |
| **TLS: Caddy** | v2.11.9, Apache-2.0, official image has arm64 | $0 | Automatic Let's Encrypt; ports 80/443 open. An ALB/ACM path would add an hourly load-balancer charge: **not priced here, not needed**. |
| **Backups: S3 Standard** | per GB-month | **$0.0245/GB** (first 50 TB); PUT/COPY/POST/LIST **$0.0054 per 1,000**; GET **$0.0043 per 10,000** | 20 GB of backups ≈ $0.49/month; add a lifecycle rule to S3 Standard-IA ($0.0135/GB) after N days. Versioning + Object Lock optional. |
| **Secrets: SSM Parameter Store** | Standard parameters incl. SecureString | **No additional charge** (AWS pricing page/docs); SecureString with the default AWS-managed `aws/ssm` key has free key storage; KMS includes 20,000 requests/month free | **Chosen.** Advanced parameters $0.05/param/month if ever needed. |
| Secrets Manager | per secret | **$0.40/secret/month**, $0.05 per 10,000 API calls (≈ $2.00/month for 5 secrets) | Use only if automatic rotation is needed. |
| KMS customer-managed key | per key | $1.00/month | Not needed in the MVP. |
| Route 53 hosted zone | per zone | $0.50/month (first 25 zones) | Any external DNS works; **domain registration is not covered by promotional credits** (AWS credit terms). |
| CloudWatch | alarms / logs | Alarm (standard) **$0.10/month**; custom log ingestion **$0.63/GB** (Standard class); log storage $0.0324/GB-month | Keep logs on the host (journald/Docker local) and ship only errors/audit-verify results; ≈ 6 alarms ≈ $0.60. |
| ECR | storage | **$0.10/GB-month** | Optional; GHCR is the free alternative (needs a pull token in SSM). A few images ≈ pennies. |
| NAT gateway | per hour | $0.052/h (≈ $38/month) | **Never in this design.** |
| Interface VPC endpoint | per hour | $0.012/h (≈ $8.8/month each) | **Not used.** |
| Site-to-site VPN connection | per hour | $0.05/h (≈ $36.5/month) | Not needed: Qwen stays in the same VPC (§6). |

### 3.1 Monthly cost of the always-on part (arithmetic on the verified prices above)
| Line | EC2 t4g.small (recommended) | Lightsail 2 GB (fallback) |
|---|---|---|
| Compute | $14.02 | $12.00 (includes IPv4, 60 GB SSD, 3 TB transfer) |
| Disk (gp3 20 GB) | $1.90 | included |
| Public IPv4 | $3.65 | included |
| S3 backups (≈ 10-20 GB + requests) | $0.35-0.5 | $0.35-0.5 |
| DNS (Route 53 zone, optional) | $0.50 | $0.50 |
| CloudWatch alarms + minimal logs | ≈ $1.0 | ≈ $1.0 (Lightsail alarms: **NOT VERIFIED**) |
| **Fixed subtotal** | **≈ $21.4** | **≈ $14.0** |
**Premium of EC2 over Lightsail ≈ $7.4/month** (≈ $89/year; ≈ $7.5 without Route 53), paid for IAM instance roles (no long-lived keys on the box), SSM deploys (no SSH), same-VPC private path to the GPU box, and Graviton.

**Update 2026-12-05 (external DNS):** Route 53 is not needed (Juan's DNS is outside AWS), so drop the $0.50 line: **EC2 fixed ≈ $21.0, Lightsail fixed ≈ $13.5.** On EC2 use an **Elastic IP** for a stable DNS A record (an associated EIP is billed as public IPv4, $0.005/h, the same line already counted). Lightsail static IP pricing: NOT VERIFIED.

### 3.3 The GPU volume decides whether EC2 fits (arithmetic)
| GPU volume option | Monthly | Notes |
|---|---|---|
| Keep 130 GB gp3 as-is | $12.38 | EC2 total fixed ≈ $33.4 → **over $30**. |
| Snapshot, then recreate a 60 GB / 40 GB gp3 volume and copy the data | $5.71 / $3.81 | gp3 cannot shrink in place; required size depends on actual usage (**NOT KNOWN**). |
| Snapshot, then delete the volume (restore when GPU work is needed) | **≤ $7.02** (130 × $0.054 upper bound; snapshots store used blocks only) | Also creates the missing backup; restore adds start-up time. |
| Lightsail instead of EC2 for the CRM | — | Lightsail fixed ≈ $13.5 + GPU as-is $12.4 + 2 GPU h ≈ $27.9 → under $30. |
| Raise the budget (≈ $40) | — | Needs Juan's approval. |
**Recommendation:** snapshot the GPU volume now in any case (backup), then EC2 t4g.small + recreated ≈ 60 GB GPU volume (or snapshot-only GPU); if Juan does not want the GPU volume touched, Lightsail. Placement: CRM in **eu-central-1c**, subnet `<SUBNET_ID_1C>` of the default VPC (three /20 subnets with public-IP auto-assign), same AZ as the GPU to avoid the $0.01/GB cross-AZ rate.

### 3.2 Backup and restore design
- Nightly `pg_dump` (custom format) + continuous WAL archiving (pgBackRest MIT or WAL-G Apache-2.0) to a **private, versioned, SSE-S3 S3 bucket**; EBS snapshot of the data volume weekly (optional, $0.054/GB-month). Bucket policy denies non-TLS and public access. Instance role has put/get on its prefix only.
- **`make restore-drill`** must rebuild a scratch stack from S3 (Milestone A acceptance). Retention: 14 daily + 8 weekly (tune after seeing size).
- Documented RPO/RTO honestly: single host, single AZ: **a host loss means downtime until restore**; no HA in the MVP.

---------------------------------------------------------------------

## 4. Architecture on AWS

```
                      Internet (443)                         Internet (443, Anthropic/Microsoft clouds)
 Browser / REST ───────────────┐                                  Claude / Copilot MCP clients ─┐
                               ▼                                                                 ▼
  External DNS (e.g. crm.padel24seven.de) ► EC2 t4g.small, eu-central-1, AZ 1c + EIP, IMDSv2, SSM agent, SG: 80/443 in only
        ┌──────────────────────────────── Docker Compose ────────────────────────────────┐
        │ caddy (TLS) ─► api (Node/TS or Rust) ─► Postgres 18 + pgvector (no published port)│
        │                 │  /mcp /oauth /.well-known                                       │
        │ worker (outbox, webhooks, job queue)   agents (separate service, agent principals)│
        └───────────────┬───────────────────────────────────────┬─────────────────────────┘
                        │ AWS APIs via instance role             │ (only if Juan approves, §6) private IP, same VPC/AZ
        S3 backups ◄────┤  SSM params (secrets)                  ▼
        Bedrock (eu-central-1) ◄─ OpenAI-compatible or Converse   g6.xlarge Qwen (on demand, no public endpoint)
        optional external EU API (Mistral)
```
- **One host, no published DB port**, `crm_owner/crm_app/crm_system` roles and forced RLS exactly as `HANDOVER.md` §6.1. The startup self-check (no superuser/BYPASSRLS app role, forced RLS everywhere) still applies.
- **Memory plan (2 GiB):** Postgres ~512 MB (`shared_buffers` ≈ 256 MB), api + worker + agents + Caddy in the rest, 1-2 GB swap on EBS as a safety net. **I did not measure RSS of either stack**; Milestone A0 measures it on a real t4g.small and sets container memory limits. If it does not fit, step to t4g.medium ($28.03/month) only with Juan's OK (it breaks the budget) or move agents to run on demand.
- **Hardening:** IMDSv2 required; no SSH (SSM Session Manager); security group allows only 80/443 from anywhere; instance profile with least privilege (§7.3); EBS encryption on; automatic OS patching via a weekly SSM maintenance window; Docker images pinned by digest, non-root, read-only rootfs where possible; Caddy rate limits + app-level rate limits and DCR caps for `/mcp` and `/oauth/*` (as in `HANDOVER.md` §8.3).
- **Compose services:** `caddy`, `api`, `worker`, `agents`, `postgres` (pgvector), optionally `rauthy` (Rust variant) and `ollama` (profile `local-llm`, dev only). Images are multi-arch; **arm64 is the target**.
- **Why not ECS/Fargate/EKS/App Runner:** each adds fixed or per-vCPU-hour cost that doesn't fit $30 with the GPU line; they can come later with the same images.

---------------------------------------------------------------------

## 5. Models

### 5.1 Amazon Bedrock in eu-central-1 (after account verification)
Verified from the AWS Price List (Bedrock offers, eu-central-1, published 2026-12-03). **USD per 1M tokens, standard on-demand, in-region Frankfurt unless noted.** Availability of each model in the account is **NOT VERIFIED** until the account is verified (check the console/`ListFoundationModels`).

| Model | Input | Output | Cost of 1M in + 0.2M out (arithmetic) | Notes |
|---|---|---|---|---|
| Amazon Nova Micro | 0.046 | 0.184 | $0.083 | Text only, cheapest. |
| **Amazon Nova Lite** | 0.078 | 0.312 | **$0.140** | Amazon first-party. |
| gpt-oss-20b | 0.09 | 0.40 | $0.170 | Open weights. |
| Ministral 3B / 8B / 14B (3.0) | 0.12 / 0.18 / 0.24 (in = out) | | $0.144 / $0.216 / $0.288 | Mistral open models on Bedrock. |
| **Qwen3 32B** | 0.20 | 0.79 | **$0.358** | **Qwen as pay-per-token.** Model card: 32K context, 8K max output, hybrid reasoning, in-region only (no geo/global profile), OpenAI-compatible Chat Completions via `bedrock-mantle`. |
| gpt-oss-120b | 0.20 | 0.79 | $0.358 | |
| Qwen3 Next 80B A3B | 0.168 | 1.44 | $0.456 | |
| Claude Haiku 5.5 (EU geo / regional rate) | 0.11 | 0.55 | $0.220 | Global profile 0.10 / 0.50. Billed through AWS Marketplace rows (see credits caveat). |
| Claude Haiku 4.5 (EU geo / regional rate) | 1.10 | 5.50 | $2.20 | Global profile 1.00 / 5.00; roughly 6-16x pricier than the small open models. |
| Cohere Embed Multilingual | 0.10 | n/a | | Embeddings option (Titan/other embedding model prices **NOT extracted**). |
Illustrative monthly workload (my assumption, **not measured**): 20M input + 4M output tokens/month → Nova Lite **$2.81**, Nova Micro $1.66, gpt-oss-20b $3.40, Ministral 8B $4.32, Qwen3 32B **$7.16**, Haiku 5.5 $4.40, Haiku 4.5 $44.

**Residency and routing (AWS docs):** *In-Region* keeps requests in one Region. *Geographic EU cross-Region inference* routes only within EU Regions; it is **priced at the source-Region rate, no routing surcharge**, and for Claude models the EU profile is ≈ 10% above the global profile. *Global* inference may process anywhere worldwide: **not allowed for CRM content** (policy). Use **in-region or `eu.` profiles only**; block `global.` profiles with an IAM condition/SCP-style deny where possible. Models without a geo profile (e.g. Qwen3 32B) run in-region.
**Endpoints (verified from the Qwen3 32B model card):** `bedrock-runtime` (Converse/Invoke) and **`bedrock-mantle` with an OpenAI-compatible Chat Completions API** (`https://bedrock-mantle.eu-central-1.api.aws/v1`, model id `qwen.qwen3-32b`) using a Bedrock API key. **Consequence: our OpenAI-compatible `LlmProvider` works unchanged for Bedrock, local Qwen, Ollama and Mistral; only `baseURL` + key differ.** Prefer the instance role + `bedrock-runtime` (SigV4) over long-term API keys when feasible; if a Bedrock API key is used, it lives in SSM and is scoped/rotated.
**Credits caveat (important):** AWS promotional credits do **not** apply to AWS Marketplace charges unless the credit says so; **Activate credits are explicitly allowed for third-party models invoked on Bedrock**, other promotional credits may not be. The price rows for Claude and OpenAI GPT models appear as **Marketplace-style rows** (`MP:` usage types), while Nova, Qwen, gpt-oss, Gemma, Ministral and Mistral rows are plain Bedrock rows. **NOT VERIFIED which of these your credits cover:** check Billing → Credits → *Applicable products* and run a $0.10 test per model family.
**Bedrock status (AWS agent, 2026-12-05 19:58 CET): unusable.** Verification incomplete, no support case filed; Claude invoke → AccessDenied; Nova Lite → daily token quota 0 (not adjustable); EU inference profiles visible but unusable. Until fixed: MockProvider + Ollama (dev), Mistral EU (§5.3, Juan's OK + DPA) for interactive agents, Qwen GPU batch (§6, approval).

### 5.5 Juan's action: Bedrock verification support case
1. AWS Console → Support Center → Create case: ask to complete **account verification for Amazon Bedrock** and to **raise the Nova Lite/Micro daily token quota in eu-central-1** (currently 0); describe the use (internal CRM, EU, low volume).
2. Billing → Credits → *Applicable products*: check Bedrock Nova, Qwen3 32B, Lightsail.
3. After approval: one ≈ $0.10 test per model family (Milestone A0), record latency/tokens. Only then switch routing step 1 to Bedrock.

### 5.2 Qwen on AWS (existing GPU): batch worker, not a primary
- **Economics (arithmetic):** at $1.0064/h and 60 tok/s on one stream, 1M output tokens cost ≈ **$4.66** of GPU time at 100% utilisation (≈ $9.98 per 1M at 28 tok/s). Bedrock Qwen3 32B output is **$0.79 per 1M**. The GPU only makes sense for what Bedrock can't do: the **uncensored custom 2-bit model, 409K context**, or "never leaves my own box" batch jobs.
- It **cannot be the always-on primary** (single slot; on demand; stops after 30 min idle / 4 h after boot; $30 cap).
- Use: **optional batch/offline worker** with a private path (§6), started only when the job queue has batch work, concurrency 1, idle-stop retained.

### 5.3 External pay-per-token API as the fallback (Mistral, EU endpoint)
Verified from Mistral's docs (2026-12-05): USD per 1M tokens, global endpoint: **Mistral Small 4 $0.15 in / $0.60 out; Ministral 3 8B $0.15 / $0.15; Ministral 3 3B $0.10 / $0.10; Mistral Large 4 $0.70 / $2.10**. **EU regional inference (`api.eu.mistral.ai`) is billed at 1.1x** (Small 4 → $0.165 / $0.66; 1M in + 0.2M out ≈ $0.297; 20M + 4M ≈ $5.94) and processes in the EU/EFTA, **but** Agents/Batch/Files API are not available on regional endpoints, only function calling is supported as a regional tool, and the **control plane (account, keys, billing, usage analytics) is not regional**. It is a **separate vendor and a DPA decision for Juan** (CRM content leaves AWS). Not charged to AWS credits. Off by default, per-agent allow flag, kill switch.

### 5.4 Routing policy (in `crm-llm` / `llm` package)
1. **Interactive (MCP/UI-triggered) and scheduled agents → Bedrock Nova Lite/Micro once verified (§5.5); until then → Mistral EU for agents with `allow_external=true` (Juan's OK + DPA), else queue (`waiting_for_model`).** Configurable per agent.
2. If Bedrock is down/throttled or still unverified → **external EU API only for agents with `allow_external=true`**, else queue (`waiting_for_model`). Mistral spend is a separate vendor bill: it does not count toward AWS Budgets or credits, so the in-app token budget is its only guard.
3. **Batch/offline jobs** (backfills, long-context summaries) → Bedrock first; **Qwen GPU only if approved (§6)**.
4. **Dev/CI:** `MockProvider` (CI), Ollama (local). Nightly eval on Bedrock.
5. **Token budgets** (`llm_budgets`, per tenant/agent/day/month, hard stop → `waiting_for_budget`) before every paid call; plus an AWS-side Budgets alarm. `llm_calls` stores metadata only.
6. **Queue-tolerant runtime** (persisted `agent_runs`/steps, resumable; LLM calls as jobs with per-backend concurrency, leases, backoff with jitter, priorities, deadlines, circuit breaker; states `queued | waiting_for_model | running | waiting_for_budget | waiting_for_approval | done | failed`) exactly as in `HANDOVER-rust-azure.md` §7.3; implement it in TypeScript or Rust per the chosen stack. **Backend concurrency: Qwen = 1.**
7. The **MCP exception** (data fetched by Claude/Copilot goes to Anthropic/Microsoft) is unchanged and is separate from this routing (`HANDOVER.md` §10).

---------------------------------------------------------------------

## 6. Qwen as an on-demand batch worker over private VPC networking: **REQUIRES JUAN'S APPROVAL**

**Nothing in this section may be implemented, and nothing in the AWS account may be changed, until Juan approves each item below explicitly.** It changes the AWS account that currently holds the GPU box and its budget guards.

**Design (private-only, consistent with Juan's "no public endpoint"):**
- CRM host and GPU instance in **the same VPC and the same AZ** (same-AZ private traffic is not charged by the AZ-to-AZ rate; cross-AZ would be $0.010/GB each way).
- GPU instance gets **no public IP and no public route**; security group allows the llama-server port **only from the CRM host's security group**; the Bearer key stays and lives in SSM.
- A small **`qwen-controller` job** on the CRM host: when the job queue holds batch work for backend `qwen`, call `ec2:StartInstances` on **that one instance**, poll `GET http://<private-ip>:<port>/v1/models` until healthy, drain jobs one at a time (concurrency 1), then let the existing idle-stop (30 min idle / 4 h max) stop it. The **private IPv4 of a stopped/started EC2 instance stays the same** within a VPC (standard EC2 behaviour; confirm on this instance).
- **Guards:** a hard daily cap of GPU hours in the controller (default 2 h/day, configurable), refuse to start if the month-to-date AWS Budgets state is above 80%, never start without queued work, alarm on any start outside a batch window. Existing auto-stop at 100% stays.
- Alternative **outbound-pull worker** (EC2 box connects out to a lease endpoint on the CRM): needs outbound egress from the GPU box (which means a public IP or NAT, i.e. more cost/surface), so private same-VPC is simpler.
- **If the GPU box lives in a different VPC/region/account:** VPC peering or a VPN would be required: **not priced here (a site-to-site VPN connection is $0.05/h ≈ $36.5/month, which alone breaks the budget)**. Then keep Qwen manual (SSH tunnel, dev only).

**Approval checklist for Juan (each is a separate yes/no):**
1. Place the CRM host in the GPU instance's VPC and AZ: **default VPC `<DEFAULT_VPC_ID>`, subnet `<SUBNET_ID_1C>` (eu-central-1c)** (facts from the AWS agent).
2. Remove the GPU instance's public IP and change its security group to allow only the CRM host's SG.
3. Grant the CRM host's instance role `ec2:StartInstances`/`DescribeInstances` on that single GPU instance (and nothing else); keep the existing stop guards.
4. Allow the controller to start the GPU automatically for batch work, within the daily/monthly GPU-hour caps above.
5. **GPU volume (130 GB gp3, ≈ $12.4/month, no snapshot today):** approve a snapshot now and choose keep / recreate smaller / snapshot-only (§3.3).
If any answer is "no", Qwen stays outside the CRM (manual SSH tunnel) and batch work goes to Bedrock.

---------------------------------------------------------------------

## 7. Infrastructure as code (CDK) and account layout

### 7.1 Tool choice
**AWS CDK v2 in TypeScript**: `aws-cdk-lib` 2.278.0 (Apache-2.0), Apache-2.0 CLI repo. Terraform 1.17.3 is **BUSL** (not chosen, consistent with the licence policy); **OpenTofu 1.13.11 (MPL-2.0)** is a valid alternative if Juan prefers HCL. CDK is a build tool, not linked into the product, and works for both app variants (it is TypeScript even if the app is Rust).

### 7.2 Repo layout and stacks
`infra/` (CDK app): `NetworkStack` (reuse the existing default VPC unless §6 says otherwise; **no NAT, no endpoints**), `HostStack` (EC2 t4g.small, encrypted gp3 20 GB, instance profile, SG 80/443, SSM maintenance window, user-data that installs Docker + Compose plugin and pulls the compose bundle), `DataStack` (S3 backup bucket: private, versioned, SSE, TLS-only policy, lifecycle), `ConfigStack` (SSM parameters as placeholders: **no secret values in CDK/git**), `GuardStack` (AWS Budgets, SNS email topic, CloudWatch alarms, budget action role), `CiStack` (GitHub OIDC provider + deploy role). Tags on everything: `project=crm`, `env=prod|staging`, `cost-center`. Use CDK context for account/region; **region pinned to eu-central-1**; `cdk diff` in PRs.
**Do not run `cdk bootstrap`/`deploy` or create anything in AWS without Juan's go** (Milestone A.5 acceptance requires his OK and a budget check).

### 7.3 IAM (least privilege)
- **Host instance role:** `AmazonSSMManagedInstanceCore`; S3 get/put/list only on the backup bucket prefix; `ssm:GetParameter(s)` on `/crm/*` (+ `kms:Decrypt` only if a CMK is used); `bedrock:InvokeModel`/`InvokeModelWithResponseStream`/`Converse*` on explicit model/profile ARNs for eu-central-1/EU (deny global profiles); and, **only if §6 is approved**, `ec2:StartInstances`/`DescribeInstances` on the single GPU instance ARN.
- **GitHub deploy role:** assumed via OIDC (below); can `ssm:SendCommand` to the host with a document allow-list, read ECR/GHCR (if used), run `cdk deploy` only on a separate, more tightly protected role (manual approval environment).
- **Budget action role:** trust `budgets.amazonaws.com`; AWS-managed `AWSBudgetsActions_RolePolicyForResourceAdministrationWithSSM` for EC2 stop actions.

---------------------------------------------------------------------

## 8. CI/CD: GitHub Actions with OIDC

- **No long-lived AWS keys.** IAM OIDC identity provider for `token.actions.githubusercontent.com`; deploy role trust policy conditioned on `sub` (`repo:<org>/<repo>:environment:prod` or `ref:refs/heads/main`) and `aud=sts.amazonaws.com`. Workflows use `aws-actions/configure-aws-credentials@v6` (v6.3.2, MIT) with `permissions: id-token: write, contents: read`. Never pass untrusted event data into role/audience inputs.
- **Pipeline:** lint + typecheck + unit + **RLS tests on a real Postgres container** + licence gate (npm `license-checker-rseidelsohn` or `cargo deny`) → build **multi-arch (arm64) images** → push to ECR ($0.10/GB-month) or GHCR → `cdk diff` (PR) / `cdk deploy` (protected environment, manual approval) → **deploy via SSM Run Command** (`docker compose pull && docker compose up -d`, then smoke tests: `/healthz`, MCP `tools/list`, `audit verify`) → roll back by redeploying the previous image digest. Run Command has no per-command line item in the price list (**confirm**).
- **arm64 builds:** Node images build for arm64 trivially with Buildx/QEMU. **Rust** arm64 needs cross-compilation (`cargo-zigbuild`/`cross`) or arm64 runners (**availability/cost for private repos NOT VERIFIED**).
- **Environments:** `staging` can be the same host with a second Compose project and separate DB (cheapest), or none (use local Compose + one prod host) until MCP web connectors must be tested; decide in A.5.

---------------------------------------------------------------------

## 9. Cost control, alarms and how long the credits last

### 9.1 Guards (layered; none alone is a hard cap)
1. **AWS Budgets:** monitoring is free; **the first two action-enabled budgets are free per month**, then $0.10/day each. Budget 1: monthly cost, alerts at 50/80/100% actual and 100% forecast (SNS email). Budget 2 (**action-enabled**): on 100% actual → stop the GPU instance via SSM action (+ attach a deny-`ec2:StartInstances` policy to the controller role). **Budgets data refreshes up to ~3×/day, so an action can fire hours after the spend** → also use (2)-(4).
   **Existing account budgets (AWS agent, 2026-12-05):** `qwen-gross-guard` $30 (stops the GPU via SNS + Lambda), `max-10-usd` $30 (email only), `qwen-net-guard` $10 (net of credits); plus the GPU's 30-min idle-stop alarm and 4 h systemd poweroff. **They are account-wide, so CRM spend counts toward them**: with EC2 + the GPU volume as-is (≈ $33.4 fixed) `qwen-gross-guard` would fire every month. **Proposed re-scope (needs Juan's approval; change nothing without it):** tag `project=crm` / `project=qwen` and activate cost allocation tags; scope `qwen-gross-guard` to `project=qwen` (or the instance); add `crm-guard` filtered to `project=crm` with **alerts only** (never a budget action on the CRM host); keep an account-total $30 email budget (rename `max-10-usd`); keep `qwen-net-guard`; **verify the stop Lambda targets only `<GPU_INSTANCE_ID>`**.
2. **Token budgets in the app** (hard stop, §5.4) and Bedrock service-level quotas left at defaults/low.
3. **GPU controller caps** (§6) + the existing idle-stop (30 min idle / 4 h) + a CloudWatch alarm on instance state `running` > 2 h.
4. **CloudWatch alarms** ($0.10 each): host CPU credit balance, disk > 80%, status check failed, backup age > 26 h, S3 bucket size growth, `audit verify` failed (custom metric via host script).
5. **Cost allocation tags** + a weekly Cost Explorer check (manual). Cost Anomaly Detection: **pricing NOT VERIFIED**, optional.
6. A monthly `docs/cost-report.md` (host, S3, tokens, GPU hours) generated by a script; surprises → stop and ask.

### 9.2 Monthly cost scenarios (AWS bill only; arithmetic; USD; variable lines are assumptions) — revised 2026-12-05 with the GPU volume
| Scenario | CRM fixed | GPU volume | GPU hours | AWS tokens | **Total** | ≤ $30? |
|---|---|---|---|---|---|---|
| E1 EC2 + GPU volume as-is, no GPU use | 21.0 | 12.4 | 0 | 0 | **≈ $33.4** | no |
| E2 EC2 + GPU volume as-is + 2 GPU h | 21.0 | 12.4 | 2.01 | 0 | **≈ $35.4** | no |
| **E3 EC2 + GPU volume recreated at 60 GB + 2 GPU h (recommended if Juan accepts)** | 21.0 | 5.7 | 2.01 | 0 | **≈ $28.7** | yes (≈ $1.3 slack) |
| E3b = E3 + Nova Lite (20M in + 4M out) after verification | 21.0 | 5.7 | 2.01 | 2.81 | ≈ $31.5 | no (≈ $29.5 with 0 GPU h) |
| E4 EC2 + GPU kept only as a snapshot, no GPU use | 21.0 | ≤ 7.0 | 0 | 0 | **≤ $28.0** | yes |
| L1 Lightsail + GPU volume as-is + 2 GPU h | 13.5 | 12.4 | 2.01 | 0 | **≈ $27.9** | yes |
| L2 Lightsail + GPU 60 GB + 2 GPU h | 13.5 | 5.7 | 2.01 | 0 | **≈ $21.2** | yes |
| L2b = L2 + Nova Lite | 13.5 | 5.7 | 2.01 | 2.81 | ≈ $24.0 | yes |
Mistral EU interim tokens (same sample: Ministral 3 8B EU ≈ $3.96, Small 4 EU ≈ $5.94) are a **separate vendor bill**, outside AWS Budgets and credits. Internet data-transfer-out: NOT VERIFIED (not extracted). Previous version of this table (≈ $26.2 EC2 / $18.8 Lightsail) is superseded: it excluded the GPU volume.

### 9.3 Credit runway (≈ $152; signup credit expires 2027-11-01; activity-credit expiry NOT VERIFIED)
| Monthly AWS spend (credits-eligible) | Months the $152 lasts |
|---|---|
| $13 | ≈ 11.7 (the "spend it all by Nov 2027" rate) |
| $21.2 (L2) | ≈ 7.2 |
| $24.0 (L2b) | ≈ 6.3 |
| $27.9 (L1) | ≈ 5.4 |
| $28.0 (E4) | ≈ 5.4 |
| $28.7 (E3) | ≈ 5.3 |
| $33.4 (E1) | ≈ 4.6 |
| $35.4 (E2) | ≈ 4.3 |
The credits are already being consumed before the CRM exists (GPU volume ≈ $12.4/month; $5.84 gross in December by the 5th), so a January start begins below $152. Credits only offset **eligible** charges (promotional terms exclude Marketplace, domain registration, upfront RI/SP fees). **Lightsail and Qwen3 32B eligibility NOT VERIFIED** (Juan checks *Applicable products*).
Decision hooks: E3/E4 if Juan accepts touching the GPU volume; L1 if not; raise the budget to ≈ $40 only with Juan's explicit approval. To stretch credits to Nov 2027: Lightsail + snapshot-only GPU + no GPU hours + Nova Micro.

---------------------------------------------------------------------

## 10. GDPR, residency and security (AWS)
As `HANDOVER.md` §10 with: all CRM data at rest in **eu-central-1** (EBS, S3 backups); inference in-region or EU-geo only (deny global profiles); external EU API only by explicit opt-in and DPA; no prompt content or PII in logs; secrets only in SSM; IMDSv2; no public DB; S3 TLS-only, private, versioned; `dsr export|erase` as in the Node plan, **backups hold erased data until they expire**: document the retention and the erase-on-restore procedure. A DPA review with AWS (standard) and each external vendor is Juan's action.

---------------------------------------------------------------------

## 11. Node/TypeScript vs Rust on AWS, and my recommendation

| Dimension | **Node/TypeScript** (`HANDOVER.md` stack) | **Rust** (`HANDOVER-rust-azure.md` stack, AWS hosting) |
|---|---|---|
| Time to MVP (matters: credits expire and the box burns ≈ $20+/month once deployed) | **Faster**: one language, mature web ecosystem. | Slower (compile times, async Rust, more hand-written plumbing, **A0 spikes**). |
| OAuth AS for MCP | **`oidc-provider` embedded** (MIT, 9.16.0; PKCE, RFC 8707, RFC 8414, CIMD draft-03, DCR): no extra container. | **No mature server-side library**; Rauthy sidecar (0.38.0, pre-1.0, Apache-2.0) or `oidc-provider` sidecar: one more service on a 2 GiB host + a spike. |
| MCP SDK | Official TS SDK 2.4.0 (Apache-2.0). | Official rmcp 3.12.1 (Apache-2.0). Both first-class. |
| AWS SDKs | `@aws-sdk/client-*` 3.1185.0 (Apache-2.0), mature. | `aws-sdk-*` crates 1.x (Apache-2.0; e.g. `aws-sdk-bedrockruntime` 1.158.0), fine. **And Bedrock is OpenAI-compatible, so a plain HTTP provider works in both.** |
| Memory on t4g.small | Node typically heavier (**not measured**). | Rust typically lighter (**not measured**); saves headroom but Rauthy adds ~35-65 MB per its README. A0 measures both. |
| arm64 builds | Trivial. | Needs cross-compile or arm64 runners (private-repo runner availability **NOT VERIFIED**). |
| Safety/robustness | TS types + zod; GC runtime. | Strongest static guarantees; single small binary. |
| Shared conventions with Terr | None. | `llm` trait, clippy/deny gates, crate boundaries. |
| Hiring/maintenance, ecosystem churn | Large pool; watch TS 7 / Drizzle v1 RC / Node 26 as in the Node plan. | Smaller pool; MSRV/dep churn. |
| Cost on AWS | **Same** hosting cost for both (t4g.small, same services). The stack does not change the AWS bill. | |
**Recommendation: Node/TypeScript for the AWS build.** Reasons: (1) the budget and credits are time-boxed, so velocity beats elegance; (2) OAuth for MCP is the riskiest component and Node has the mature embedded option, which also keeps the 2 GiB host simple (no extra IdP container); (3) arm64/CI is trivial; (4) the AWS bill is identical, so there is no cost reason to prefer Rust. **Choose Rust instead if** Juan wants one language with Terr and accepts the A0 spikes (rmcp + Rauthy) and a slower MVP; the domain design, tests and acceptance criteria are the same and `HANDOVER-rust-azure.md` supplies the Rust specifics. Either way, **use the OpenAI-compatible provider for Bedrock/Qwen/Ollama/Mistral**.

---------------------------------------------------------------------

## 12. Milestones (one commit per item; lint, typecheck/clippy, unit + RLS tests green after each)

**Order: A0 → A → A.5 → B → C → D → E. Stop after each milestone and wait for Juan's review.** MVP = A0 + A + A.5 + B + C + D + E (same product as the Node plan). F-H are post-MVP. **No AWS resource is created before A.5 and Juan's explicit go.**
- **J0. Juan's actions (no code).** Bedrock support case (§5.5); *Applicable products*; snapshot of the GPU volume; choose E3/E4/L1/L2 or a higher budget (§9.2); approve or reject the budget re-scope (§9.1); Mistral EU yes/no + DPA; domain (§13). **Accept J0:** answers recorded in `docs/decisions.md`.
- **A0. Spikes (local, no AWS spend unless noted).** (1) Measure RSS/CPU of the chosen stack's Compose bundle (arm64 via QEMU or a one-hour t4g.small test **with Juan's OK**: cost ≈ $0.02/h). (2) OAuth/MCP spikes per the chosen stack (`HANDOVER.md` §8.8 rows 1-6; for Rust also rmcp + Rauthy). (3) Only after the Bedrock support case is resolved: invoke Nova Lite and Qwen3 32B via the OpenAI-compatible endpoint from a scratch script; check *Applicable products* for credits; record real latency and token counts. **Accept A0:** results in `docs/spikes.md`; stack choice confirmed; memory fits or the fallback is decided.
- **A. Foundations (local).** As `HANDOVER.md` §14 A (and `HANDOVER-rust-azure.md` §12 A for Rust): workspace, CI with licence gate, schema/RLS/roles, auth, command layer, audit, outbox + queue, Compose with Caddy, backup script and restore drill against a local MinIO-like target or a scratch directory.
- **A.5. AWS landing zone (needs Juan's go).** CDK stacks (§7), GitHub OIDC role, Budgets + alarms (§9), S3 backup bucket, SSM params, EC2 host, Caddy certificate, deploy via SSM, **`make restore-drill` from S3**. **Accept A.5:** `cdk diff` clean; a hello-world revision deploys from GitHub Actions with no stored AWS keys; Budgets email test fires; restore from S3 works; month-end projected cost recorded in `docs/cost-report.md`.
- **B. Core domain + API + CSV + customise.** As the chosen stack's plan.
- **C. Approvals + MCP + OAuth.** As the chosen stack's plan, with web connectors tested against the AWS host (public 443). **Accept C** as in `HANDOVER.md` §14 C.
- **D. Web UI (thin).** As the chosen stack's plan.
- **E. crm-agents + LLM routing.** `LlmProvider` (OpenAI-compatible for Bedrock/Mistral/Ollama/Qwen, plus Mock), token budgets + hard stops, queue-tolerant runtime, two agents, eval sets, GDPR commands. **Accept E:** account creation yields a sourced research note within 2 minutes on the available backend (Bedrock once verified, else Mistral EU if approved); budget exhausted → `waiting_for_budget` and no paid call; Bedrock unavailable (simulated) → jobs queue, breaker opens, external API only for allowed agents; `dsr erase` works and `audit verify` passes. **THIS IS THE MVP.**
- **F. (post-MVP)** Mail/calendar, leads, more agents. **G.** Search (Meilisearch CE/OpenSearch) and memory. **H.** Scale/edge and **Qwen private batch worker (needs §6 approval)**, WAF/ALB, RDS or Aurora only if budget changes, second AZ.

---------------------------------------------------------------------

## 13. Open questions (ask Juan; don't guess)
Answered by the AWS agent on 2026-12-05 (no longer open): plan type (PAID), credit amounts/expiry of the $100 signup credit, GPU VPC/AZ/subnet/volume, budgets in place, Bedrock status, Route 53 state.
1. **Host + GPU volume:** E3 (EC2 + 60 GB GPU volume), E4 (EC2 + snapshot-only GPU), L1/L2 (Lightsail) or raise the budget to ≈ $40?
2. **Actual used space on the 130 GB GPU volume** (sets the smallest size and the real snapshot cost).
3. **Budget re-scope (§9.1):** approve tags + scoping `qwen-gross-guard` + `crm-guard` alerts-only + renaming `max-10-usd`? Thresholds?
4. **Does the stop Lambda filter on `<GPU_INSTANCE_ID>`?** Must be confirmed before the CRM host joins the account.
5. **Bedrock:** will Juan open the support case now? First model Nova Lite or Micro?
6. **Credits:** what do *Applicable products* list (Lightsail, Nova, Qwen3 32B)? Expiry of the 4 × $20 activity credits?
7. **Mistral EU interim:** yes/no, which agents, who signs the DPA?
8. **Private Qwen worker (§6):** approve items 2-5?
9. **Domain:** `crm.padel24seven.de` via Juan's external DNS (is that the right brand for the company CRM?) or a new domain? It becomes the OAuth issuer.
10. **Token budget** per month (suggest ≤ $3-5) and GPU-hours cap (suggest ≤ 2 h/day, ≤ 10 h/month).
11. **Stack:** Node (recommended) or Rust?
12. **Staging:** a second Compose project on the same host, or none until MCP connector tests?
13. Language(s) for UI/drafts, team size, embedding model/dimension.

## 14. Risks
- **Budget:** EC2 + the GPU volume as-is is ≈ $33.4/month fixed, i.e. **over the $30 cap before any use**; GPU hours and tokens add on top; Budgets lags by hours. Mitigation: J0 decision (§9.2), tag-scoped budgets, caps, monthly report.
- **Account-wide budgets:** CRM spend can trip `qwen-gross-guard`; if its Lambda does not filter by instance it could stop the CRM host. Mitigation: §9.1 re-scope, verify the Lambda.
- **GPU box has no backup** (no AMI, no snapshot). Mitigation: snapshot now (Juan).
- **Credits:** exclude Marketplace (Claude on Bedrock most likely not covered); Lightsail/Qwen3 32B eligibility unknown; activity-credit expiry unknown. Account is on the PAID plan (no six-month closure). Mitigation: *Applicable products*, $0.10 test calls.
- **Single host, single AZ:** downtime until restore; mitigation: tested restore drill, EBS snapshots, documented RTO.
- **Memory pressure on 2 GiB:** measured in A0; fallback sizes cost more.
- **Bedrock unusable for an unknown time** (verification incomplete, Nova quota 0): mitigated by Mock/Ollama, Mistral EU (if approved), Qwen batch and the queue-tolerant runtime; without Mistral, interactive agents wait.
- **Residency nuance:** geo EU profiles may route to other EU Regions; global profiles are denied; external API and MCP clients send data to vendors: explicit opt-ins and DPAs.
- **Public attack surface** (`/mcp`, `/oauth/*`) and **RLS misconfiguration**: as `HANDOVER.md` §16.
- **Private Qwen link** changes IAM/network on the account holding the GPU: only after approval; start permission scoped to one instance.
- **Price drift:** all numbers are list prices read on 2026-12-05.

---------------------------------------------------------------------

## 15. Design deltas from the reverse engineering (2026-12-05; details and Evidence IDs in `research/REVERSE-ENGINEERING.md`)
These refine `HANDOVER.md` §6-§8 for whichever stack is chosen; they change no AWS cost.
1. **Proposals with field snapshots and conflicts** (pattern from Twenty's `propose_tool_call`): `agent_proposals` stores `snapshot jsonb` of the touched fields and a mandatory one-line `summary`; approvers may edit **only proposed fields**; at execution, current ≠ snapshot → status `conflict` with the latest values (never blind overwrite); statuses `pending | approved | rejected | executed | failed | conflict | expired`; **one record per proposal** (batches = N proposals or one card listing each record). Approval stays human-only in the UI.
2. **MCP tool profiles** per token/client (`read` default, `write-propose`, `admin-propose` post-MVP) — capability split as in Salesforce Hosted MCP (reads/mutations/deletes) and Zoho; **MCP disabled per tenant by default**; consent screen shows the profile; tool changes → re-consent.
3. **No delete, merge, send, export, URL-fetch, code-exec or file-read tools over MCP** (HubSpot exposes no delete; Twenty excludes open-world tools from MCP).
4. **`describe_schema` with index and detail modes**, returning the caller's read/write per object/field and an admin-authored **`ai_guidance`** text (new columns on `object_definitions`/`field_definitions`), plus `sensitivity` (`normal | personal | restricted`; `restricted` never MCP-exposed).
5. **MCP annotations generated from the command registry**; `destructiveHint` only for overwrite/delete-class commands.
6. **Per-tool `release_state`** (`ga`/`beta`, beta hidden unless the tenant opts in); lazy tool catalogue (`list_tools`/`enable_tools`) only post-MVP.
7. **Rate limit = token bucket per token/client, default 60 calls/min, burst 10** (same defaults as Salesforce's MCP server), MCP error result with retry seconds + HTTP 429 `Retry-After`.
8. **Webhooks:** sign `timestamp + "." + body` with HMAC-SHA256, send event id/nonce, document a 5-minute tolerance and a replay cache.
9. **Audit actor** = user + `client_id` + `agent_id` + `proposal_id` for every MCP/agent change; keep the hash chain (Twenty has only an analytics event log).
10. **Confirmed:** own forced Postgres RLS (Twenty's row-level permissions are Enterprise-licensed and ORM-level), OAuth 2.1 + PKCE acting as the user, CIMD + pre-registered + DCR per MCP spec 2026-07-28, PATs only for scripts, no third-party telemetry.
