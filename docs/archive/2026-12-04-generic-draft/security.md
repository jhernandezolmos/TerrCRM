# Security & Compliance

Security posture, privacy, and compliance considerations.

## Authentication

- Email + password (bcrypt/argon2), optional SSO later (Google/Microsoft)
- Sessions: JWT (short-lived access + refresh) or server sessions — decide in
  `docs/decisions.md`
- Password reset via email token
- Optional 2FA (TOTP) for admin accounts (Phase 3+)

## Authorization

- Enforced server-side on every request (see permissions.md)
- API keys: hashed at rest, scoped, revocable, rate-limited

## Data Protection

- TLS everywhere (app + DB)
- Encryption at rest (DB/disk level)
- Secrets via environment variables / secret manager, never in repo
- API keys and webhook secrets stored hashed or encrypted

## Audit Trail

- `audit_log` table: actor, action, record type/id, field diffs, timestamp
- Retention: keep ≥ 2 years; archive older
- Admin view: filter by record, user, date range

## Privacy & Compliance

- **Data export**: every record exportable (NFR4) — supports portability
- **Deletion**: hard delete with related-record cleanup, or soft delete with
  purge option; document the choice
- **PII minimization**: collect only what's needed (name, email, phone, title)
- **GDPR-style requests**: export all data for a person; delete on request
- **Email logging**: inbound/outbound email stored as activities; note
  retention policy

## Webhook Security

- Signed payloads (HMAC signature header)
- Retry with exponential backoff (e.g., 5 attempts)
- Disable/enable per endpoint; alert on repeated failures

## Rate Limiting & Abuse

- Per-key and per-user limits (see api.md)
- Login rate limiting (brute-force protection)
- Optional CAPTCHA on public lead forms

## Incident Response (lightweight)

- Log failed auth, rule failures, webhook failures
- Admin-visible "system health" page: queue depth, failed jobs, error rate