# Claude Code

@AGENTS.md

Claude Code specifics:
- `.claude/settings.json` denies `cdk deploy|bootstrap|destroy`, the `aws` CLI and reading `.env`. Don't work around it.
- Skills in `.claude/skills/` load automatically; start with `terr-start`.
