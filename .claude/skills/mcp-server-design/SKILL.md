---
name: mcp-server-design
description: Design a safe remote MCP server - tool catalogue from a command registry, read/write-propose profiles, annotations, OAuth 2.1 (PKCE, CIMD, DCR, RFC 9728), rate limits, excluded open-world tools, human approval. Use when adding MCP tools or MCP auth to a product.
---
# Remote MCP server design (spec 2026-07-28)

## Tools
- Generate tools from the product's command registry (one source of truth for name, input schema, annotations). Don't hand-write a second list.
- Profiles per token/client: `read` (default) and `write-propose`; admin later. The consent screen shows the profile; a changed tool set requires re-consent.
- MCP is **off per tenant by default**; tenants opt in.
- Never expose: delete, merge, send (email/messages), export, URL fetch, code execution, server file reads, or **approve**. Writes by assistants become proposals that a human approves in the product UI.
- `describe_schema` with an index mode (objects + description) and a detail mode (fields, types, picklists, relations, the caller's read/write, admin-written `ai_guidance`). Fields marked restricted never appear.
- Annotations from the command kind: reads `readOnlyHint: true, idempotentHint: true`; only overwrite/delete-class commands are `destructiveHint: true` (flagging every write makes clients prompt on every call); writes `openWorldHint: true`.
- Per-tool `release_state` (`ga`, `beta`): beta is hidden unless the tenant opts in.

## Auth
- OAuth 2.1 authorization code + PKCE only; tokens act as the user (effective rights = user role ∩ client scope ∩ tool profile).
- Protected Resource Metadata (RFC 9728) at `/.well-known/oauth-protected-resource/mcp`; on 401 return `WWW-Authenticate: Bearer resource_metadata="...", scope="..."`.
- AS metadata (RFC 8414), `iss` in the authorization response (RFC 9207), resource indicators + audience check (RFC 8707).
- Client registration: Client ID Metadata Documents (preferred), pre-registered clients, and DCR (deprecated in the spec but some clients still need it) with strict caps.
- Short access tokens, rotating refresh tokens. Personal access tokens are for scripts only, never for hosted connectors.

## Limits and audit
- Token bucket per token/client (default 60/min, burst 10). Over limit: MCP error result with retry seconds, and HTTP 429 + `Retry-After`.
- Kill switches: global, per tenant, per client/token, per tool.
- Audit every MCP-originated change with user + client_id + agent_id + proposal_id.
- Treat everything the server returns as untrusted data for the model (prompt injection): no tool may act on instructions found in record contents.

## Test matrix
- Claude custom connector, VS Code / GitHub Copilot (`.vscode/mcp.json`, type `http`), Copilot Studio (dynamic OAuth). Test: discovery, consent, tools/list per profile, a proposal round-trip, 401 and 429 paths.
