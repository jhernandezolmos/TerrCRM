---
name: secrets-and-privacy
description: Keep secrets and personal data out of git, code, logs, images, prompts and chat - secret stores, .env handling, log redaction, GDPR basics. Use whenever code touches keys, tokens, passwords, personal data or logging.
---
# Secrets and privacy

## Secrets
- Never in git, IaC code, Dockerfiles, images, logs, test fixtures, prompts or chat. Not even "temporarily".
- Where they live: production in a secret store (AWS SSM Parameter Store SecureString, OS keychain for desktop apps); local dev in a gitignored `.env`. Commit only `.env.example` with placeholders.
- Load once at startup; pass as values, not by re-reading env everywhere. Child processes get a scrubbed env (drop `*_KEY`, `*_TOKEN`, `*_SECRET`, `AWS_*` unless needed).
- If a secret was committed: treat it as leaked. Rotate it first, then remove it from history.

## Logs
- Log ids, counts, codes and durations. Never prompt text, record field values, emails, phone numbers, tokens, cookies or `Authorization` headers.
- Defensive redaction by key name in the logger (authorization, token, secret, password, api_key, cookie, prompt, content, email, phone).
- Framework request logging that dumps bodies is off by default.
- No third-party telemetry.

## Personal data (GDPR)
- Data stays in the EU region. Every external processor (AI vendors, MCP clients' clouds) needs an explicit opt-in and a DPA, decided by the owner.
- Support export and erase per data subject; backups keep erased data until they expire: document retention and re-apply erasure after a restore.
- Fields can be classed `normal | personal | restricted`; restricted never leaves the system through AI channels.

## Before you finish
- `git diff` and grep for anything that looks like a key (`AKIA`, `sk-`, `-----BEGIN`, long random strings) before committing.
