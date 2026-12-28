# Terr documentation

| Document | What it is | Update when |
|---|---|---|
| [../AGENTS.md](../AGENTS.md) | Rules for coding agents (canonical) | a rule changes |
| [../design/terr-app/system/README.md](../design/terr-app/system/README.md) | Coding-agent design kit: selected logo, tokens, components, page patterns and assets | Reusable visual rules change |
| [../design/terr-app/README.md](../design/terr-app/README.md) | App design prototype, visual direction, screenshots and validation | UI design changes |
| [development.md](development.md) | Set up, run, test, debug, workflow | tooling or commands change |
| [architecture.md](architecture.md) | Components, data flow, security model | the design changes |
| [security-model.md](security-model.md) | Roles, permission sets, sharing, field rules, record types (D5) | the access model changes |
| [domain-model.md](domain-model.md) | CRM objects, fields, relationships, languages, import, search: the milestone B spec (D10) | the data model changes |
| [calls.md](calls.md) | Invite Omy to an online meeting, capture or import a transcript and create reviewed tasks (D45, D46) | call assistance or transcript access changes |
| [tenancy-and-sandboxes.md](tenancy-and-sandboxes.md) | Tenants, per-company configuration, starter templates, sandboxes, change sets, platform operator (D11) | tenancy or sandboxes change |
| [pages.md](pages.md) | Terr Pages: AI-drafted pages, widgets and actions with live data, human publish (D6, D8) | the Pages design changes |
| [own-ai-model.md](own-ai-model.md) | Bring your own AI model (D48) | the AI connection, what is sent or its limits change |
| [presentations.md](presentations.md) | PowerPoint files from CRM records (D47) | slides, access or the file format change |
| [workflows-and-integrations.md](workflows-and-integrations.md) | Milestone W workflows, integrations and mapping checks (D42) | Work items or delivery scope change |
| [decisions.md](decisions.md) | Decision log (D-numbered) + open J0 questions | a decision is made or a question answered |
| [milestones.md](milestones.md) | Status of every milestone | an item or milestone finishes |
| [milestones/](milestones/) | Acceptance notes per finished milestone ([template](milestones/_template.md)) | a milestone closes |
| [skills.md](skills.md) | Agent skills catalogue, sharing with the Terr coding app | a skill is added or changed |
| [spikes.md](spikes.md) | Measured spike results (A0) | a spike runs |
| [hosting-trial-mini-pc.md](hosting-trial-mini-pc.md) | Trial 1 (2026-12-07): can the bundle run on the home mini PC instead of AWS | a hosting trial runs |
| [cost-report.md](cost-report.md) | Monthly AWS cost (from A.5) | monthly |
| [reference/](reference/) | Normative handover, prompt, reverse engineering, plan (external, read-only). AWS account/resource IDs are redacted to `<AWS_ACCOUNT_ID>`, `<DEFAULT_VPC_ID>`, `<SUBNET_ID_1C>`, `<GPU_INSTANCE_ID>`; real values only in `infra/cdk.context.json` (gitignored) | Juan sends a new version (redact again) |
| [archive/](archive/) | Superseded first draft | never |

Writing style: skill `project-docs` (absolute dates, facts vs NOT VERIFIED, docs in the same commit as code).
