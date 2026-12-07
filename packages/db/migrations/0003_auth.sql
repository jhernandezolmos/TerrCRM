-- 0003 auth (D12): password + mandatory authenticator (TOTP), sessions, invites.
-- These tables hold credentials, so ONLY terr_system (the auth service's connection) can touch them.
-- terr_app gets no grant at all: a bug in a command handler can never read a password hash or a TOTP secret.
-- No tenant_id: users are global identities (memberships bind them to tenants).

create table user_credentials (
  user_id             uuid primary key references users(id),
  password_hash       text,                  -- argon2id PHC string; null until the invite is accepted
  password_changed_at timestamptz,
  totp_secret_enc     text,                  -- AES-256-GCM sealed with TERR_AUTH_KEY, bound to user_id
  totp_enabled_at     timestamptz,           -- null = enrolment pending (secret may be a draft)
  totp_last_step      bigint,                -- last accepted 30 s step: a code works once
  failed_attempts     integer not null default 0,
  locked_until        timestamptz
);

create table recovery_codes (
  user_id   uuid not null references users(id),
  code_hash text not null,                   -- SHA-256 of a high-entropy one-time code
  used_at   timestamptz,
  primary key (user_id, code_hash)
);

create table sessions (
  token_hash       text primary key,         -- SHA-256 of the cookie value; the value itself is never stored
  user_id          uuid not null references users(id),
  stage            text not null check (stage in ('mfa', 'enroll', 'full')),
  active_tenant_id uuid references tenants(id),
  mfa_attempts     integer not null default 0,
  created_at       timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  expires_at       timestamptz not null      -- absolute limit; idle limit is checked against last_seen_at
);
create index sessions_user on sessions (user_id);

create table user_invites (
  token_hash text primary key,
  user_id    uuid not null references users(id),
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['user_credentials', 'recovery_codes', 'sessions', 'user_invites'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I to terr_system using (true) with check (true)', t || '_system', t);
    execute format('revoke all on %I from terr_app', t);
    execute format('grant select, insert, update, delete on %I to terr_system', t);
  end loop;
end $$;

-- Sign-in looks a user up by email before any tenant context exists; invites create users.
create policy users_system on users to terr_system using (true) with check (true);
grant select, insert on users to terr_system;
