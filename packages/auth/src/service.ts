import { TerrError } from "@terr/core";
import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from "./crypto.js";
import {
  checkPasswordPolicy,
  generateRecoveryCodes,
  hashPassword,
  hashRecoveryCode,
  verifyAgainstDummy,
  verifyPassword,
} from "./password.js";
import { generateTotpSecret, otpauthUri, verifyTotp } from "./totp.js";

/** Initial defaults (D12), not measured: tune with real use. */
export interface AuthLimits {
  /** A signed-in session ends this long after sign-in, whatever happens. */
  sessionAbsoluteHours: number;
  /** ...or after this long without a request. */
  sessionIdleHours: number;
  /** Time to finish the authenticator step (or enrolment) after the password. */
  pendingMinutes: number;
  /** Wrong codes allowed in one pending session before it is dropped. */
  maxMfaAttempts: number;
  /** Consecutive failures (password or code) before the account locks... */
  lockAfterFailures: number;
  /** ...for this long. */
  lockMinutes: number;
  inviteDays: number;
}

export const DEFAULT_AUTH_LIMITS: AuthLimits = {
  sessionAbsoluteHours: 7 * 24,
  sessionIdleHours: 12,
  pendingMinutes: 15,
  maxMfaAttempts: 5,
  lockAfterFailures: 10,
  lockMinutes: 15,
  inviteDays: 7,
};

export type SessionStage = "mfa" | "enroll" | "full";

export interface Session {
  userId: string;
  stage: SessionStage;
  activeTenantId: string | null;
  expiresAt: Date;
}

export type LoginResult = { ok: true; token: string; stage: "mfa" | "enroll" } | { ok: false };

export interface AuthServiceOptions {
  /** A terr_system connection: the only role that can read credentials. */
  pool: Pool;
  /** TERR_AUTH_KEY (32 bytes), seals TOTP secrets. */
  authKey: Buffer;
  /** Name shown in authenticator apps. */
  issuer?: string;
  limits?: Partial<AuthLimits>;
  now?: () => number;
}

interface CredRow extends Record<string, unknown> {
  user_id: string;
  email: string;
  password_hash: string | null;
  totp_secret_enc: string | null;
  totp_enabled_at: Date | null;
  totp_last_step: string | null;
  failed_attempts: number;
  locked_until: Date | null;
}

const hours = (h: number) => h * 3_600_000;
const minutes = (m: number) => m * 60_000;

/**
 * Sign-in (D12): email + password, then a mandatory authenticator code. Sessions are opaque random
 * tokens; only their SHA-256 is stored. Every method answers the same way for "no such user" and
 * "wrong secret", so the API never reveals which emails exist.
 */
export class AuthService {
  readonly #pool: Pool;
  readonly #key: Buffer;
  readonly #issuer: string;
  readonly #limits: AuthLimits;
  readonly #now: () => number;

  constructor(opts: AuthServiceOptions) {
    this.#pool = opts.pool;
    this.#key = opts.authKey;
    this.#issuer = opts.issuer ?? "Terr";
    this.#limits = { ...DEFAULT_AUTH_LIMITS, ...opts.limits };
    this.#now = opts.now ?? Date.now;
  }

  async #tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.#pool.connect();
    try {
      await c.query("begin");
      const out = await fn(c);
      await c.query("commit");
      return out;
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }

  #at(offsetMs = 0): Date {
    return new Date(this.#now() + offsetMs);
  }

  async #lockedCreds(c: PoolClient, userId: string): Promise<CredRow | undefined> {
    return (
      await c.query<CredRow>(
        `select c.*, u.email from user_credentials c join users u on u.id = c.user_id where c.user_id = $1 for update of c`,
        [userId],
      )
    ).rows[0];
  }

  async #recordFailure(c: PoolClient, userId: string, failed: number): Promise<void> {
    const lock = failed + 1 >= this.#limits.lockAfterFailures;
    await c.query("update user_credentials set failed_attempts = $2, locked_until = $3 where user_id = $1", [
      userId,
      lock ? 0 : failed + 1,
      lock ? this.#at(minutes(this.#limits.lockMinutes)) : null,
    ]);
  }

  async #newSession(c: PoolClient, userId: string, stage: SessionStage): Promise<string> {
    const token = randomToken();
    const ttl = stage === "full" ? hours(this.#limits.sessionAbsoluteHours) : minutes(this.#limits.pendingMinutes);
    await c.query(
      "insert into sessions (token_hash, user_id, stage, created_at, last_seen_at, expires_at) values ($1, $2, $3, $4, $4, $5)",
      [sha256Hex(token), userId, stage, this.#at(), this.#at(ttl)],
    );
    return token;
  }

  /** Step 1: email + password. On success the session can only do the authenticator step (or enrolment). */
  async login(email: string, password: string): Promise<LoginResult> {
    const result = await this.#tx(async (c) => {
      const row = (
        await c.query<{ id: string }>("select id from users where email = $1", [email.trim().toLowerCase()])
      ).rows[0];
      const cred = row ? await this.#lockedCreds(c, row.id) : undefined;
      if (!cred?.password_hash) return verifyAgainstDummy(password).then(() => ({ ok: false }) as const);

      const passwordOk = await verifyPassword(cred.password_hash, password);
      if (cred.locked_until && cred.locked_until.getTime() > this.#now()) return { ok: false } as const;
      if (!passwordOk) {
        await this.#recordFailure(c, cred.user_id, cred.failed_attempts);
        return { ok: false } as const;
      }
      await c.query("update user_credentials set failed_attempts = 0, locked_until = null where user_id = $1", [cred.user_id]);
      const stage = cred.totp_enabled_at ? "mfa" : "enroll";
      return { ok: true, token: await this.#newSession(c, cred.user_id, stage), stage } as const;
    });
    return result;
  }

  /** Resolves a cookie value to a live session, enforcing absolute and idle limits. */
  async getSession(token: string | undefined): Promise<Session | null> {
    if (!token) return null;
    const hash = sha256Hex(token);
    const row = (
      await this.#pool.query<{ user_id: string; stage: SessionStage; active_tenant_id: string | null; expires_at: Date; last_seen_at: Date }>(
        "select user_id, stage, active_tenant_id, expires_at, last_seen_at from sessions where token_hash = $1",
        [hash],
      )
    ).rows[0];
    if (!row) return null;
    const now = this.#now();
    const idle = row.stage === "full" && now - row.last_seen_at.getTime() > hours(this.#limits.sessionIdleHours);
    if (row.expires_at.getTime() <= now || idle) {
      await this.#pool.query("delete from sessions where token_hash = $1", [hash]);
      return null;
    }
    // Touch at most once a minute to keep writes low.
    if (now - row.last_seen_at.getTime() > 60_000) {
      await this.#pool.query("update sessions set last_seen_at = $2 where token_hash = $1", [hash, this.#at()]);
    }
    return { userId: row.user_id, stage: row.stage, activeTenantId: row.active_tenant_id, expiresAt: row.expires_at };
  }

  async #pendingSession(c: PoolClient, token: string, stage: SessionStage) {
    const row = (
      await c.query<{ user_id: string; stage: SessionStage; mfa_attempts: number; expires_at: Date }>(
        "select user_id, stage, mfa_attempts, expires_at from sessions where token_hash = $1 for update",
        [sha256Hex(token)],
      )
    ).rows[0];
    if (!row || row.stage !== stage || row.expires_at.getTime() <= this.#now()) {
      throw new TerrError("forbidden", "sign in again");
    }
    return row;
  }

  async #wrongCode(c: PoolClient, token: string, attempts: number, cred: CredRow): Promise<never> {
    await this.#recordFailure(c, cred.user_id, cred.failed_attempts);
    if (attempts + 1 >= this.#limits.maxMfaAttempts) {
      await c.query("delete from sessions where token_hash = $1", [sha256Hex(token)]);
    } else {
      await c.query("update sessions set mfa_attempts = mfa_attempts + 1 where token_hash = $1", [sha256Hex(token)]);
    }
    return Promise.reject(new TerrError("forbidden", "wrong code"));
  }

  /**
   * Step 2: a 6-digit authenticator code or a recovery code. Returns a NEW token for a full session
   * (the pending token stops working, so a stolen pre-login cookie is worth nothing).
   */
  async verifyMfa(token: string, code: string): Promise<{ token: string; recoveryCodesLeft?: number }> {
    // Wrong-code bookkeeping must survive the error, so failures commit and are thrown afterwards.
    const outcome = await this.#tx(async (c) => {
      const s = await this.#pendingSession(c, token, "mfa");
      const cred = await this.#lockedCreds(c, s.user_id);
      if (!cred?.totp_secret_enc || !cred.totp_enabled_at) throw new TerrError("forbidden", "sign in again");
      if (cred.locked_until && cred.locked_until.getTime() > this.#now()) throw new TerrError("forbidden", "sign in again");

      const clean = code.trim();
      if (/^\d{6}$/.test(clean)) {
        const secret = decryptSecret(this.#key, cred.totp_secret_enc, cred.user_id);
        const last = cred.totp_last_step === null ? null : BigInt(cred.totp_last_step);
        const step = verifyTotp(secret, clean, this.#now(), last);
        if (step === null) return this.#wrongCode(c, token, s.mfa_attempts, cred).catch((e: unknown) => ({ error: e }));
        await c.query("update user_credentials set totp_last_step = $2, failed_attempts = 0 where user_id = $1", [cred.user_id, step.toString()]);
        return { token: await this.#upgrade(c, token, s.user_id) };
      }

      const used = await c.query(
        "update recovery_codes set used_at = $3 where user_id = $1 and code_hash = $2 and used_at is null returning 1",
        [cred.user_id, hashRecoveryCode(clean), this.#at()],
      );
      if (used.rowCount !== 1) return this.#wrongCode(c, token, s.mfa_attempts, cred).catch((e: unknown) => ({ error: e }));
      await c.query("update user_credentials set failed_attempts = 0 where user_id = $1", [cred.user_id]);
      const left = (
        await c.query<{ n: number }>("select count(*)::int as n from recovery_codes where user_id = $1 and used_at is null", [cred.user_id])
      ).rows[0]!.n;
      return { token: await this.#upgrade(c, token, s.user_id), recoveryCodesLeft: left };
    });
    if ("error" in outcome) throw outcome.error;
    return outcome;
  }

  async #upgrade(c: PoolClient, oldToken: string, userId: string): Promise<string> {
    await c.query("delete from sessions where token_hash = $1", [sha256Hex(oldToken)]);
    return this.#newSession(c, userId, "full");
  }

  /** Enrolment step 1 (session stage `enroll`): a fresh draft secret. Calling again replaces the draft. */
  async startEnrollment(token: string): Promise<{ secret: string; otpauthUri: string }> {
    return this.#tx(async (c) => {
      const s = await this.#pendingSession(c, token, "enroll");
      const cred = await this.#lockedCreds(c, s.user_id);
      if (!cred) throw new TerrError("forbidden", "sign in again");
      const secret = generateTotpSecret();
      await c.query("update user_credentials set totp_secret_enc = $2, totp_enabled_at = null, totp_last_step = null where user_id = $1", [
        s.user_id,
        encryptSecret(this.#key, secret, s.user_id),
      ]);
      return { secret, otpauthUri: otpauthUri(this.#issuer, cred.email, secret) };
    });
  }

  /** Enrolment step 2: the first code proves the app works. Returns recovery codes ONCE and a full session. */
  async confirmEnrollment(token: string, code: string): Promise<{ token: string; recoveryCodes: string[] }> {
    const outcome = await this.#tx(async (c) => {
      const s = await this.#pendingSession(c, token, "enroll");
      const cred = await this.#lockedCreds(c, s.user_id);
      if (!cred?.totp_secret_enc) throw new TerrError("validation_failed", "start enrolment first");
      const step = verifyTotp(decryptSecret(this.#key, cred.totp_secret_enc, cred.user_id), code.trim(), this.#now());
      if (step === null) return this.#wrongCode(c, token, s.mfa_attempts, cred).catch((e: unknown) => ({ error: e }));
      const { codes, hashes } = generateRecoveryCodes();
      await c.query("update user_credentials set totp_enabled_at = $2, totp_last_step = $3, failed_attempts = 0 where user_id = $1", [
        s.user_id,
        this.#at(),
        step.toString(),
      ]);
      await c.query("delete from recovery_codes where user_id = $1", [s.user_id]);
      await c.query("insert into recovery_codes (user_id, code_hash) select $1, unnest($2::text[])", [s.user_id, hashes]);
      return { token: await this.#upgrade(c, token, s.user_id), recoveryCodes: codes };
    });
    if ("error" in outcome) throw outcome.error;
    return outcome;
  }

  /**
   * Records which tenant a signed-in session works in. The caller must already have checked membership
   * (as terr_app, in that tenant's RLS context): this service cannot see tenant data.
   */
  async setActiveTenant(token: string, tenantId: string): Promise<void> {
    const res = await this.#pool.query("update sessions set active_tenant_id = $2 where token_hash = $1 and stage = 'full'", [
      sha256Hex(token),
      tenantId,
    ]);
    if (res.rowCount !== 1) throw new TerrError("forbidden", "sign in again");
  }

  async signInWorkspaces(userId: string): Promise<{ id: string; name: string }[]> {
    return (await this.#pool.query<{ id: string; name: string }>("select * from app.sign_in_workspaces($1)", [userId])).rows;
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.#pool.query("delete from sessions where token_hash = $1", [sha256Hex(token)]);
  }

  /**
   * Operator / admin: invite a person (creates the user if new). Also the MVP's password reset: a new
   * invite replaces the password when accepted. `resetAuthenticator` makes them enrol a new device.
   */
  async createInvite(
    email: string,
    displayName: string,
    opts: { createdBy?: string; resetAuthenticator?: boolean } = {},
  ): Promise<{ userId: string; token: string; expiresAt: Date }> {
    const normalized = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw new TerrError("validation_failed", "invalid email");
    return this.#tx(async (c) => {
      await c.query("insert into users (id, email, display_name) values ($1, $2, $3) on conflict (email) do nothing", [
        randomUUID(),
        normalized,
        displayName.trim() || normalized,
      ]);
      const userId = (await c.query<{ id: string }>("select id from users where email = $1", [normalized])).rows[0]!.id;
      await c.query("insert into user_credentials (user_id) values ($1) on conflict (user_id) do nothing", [userId]);
      if (opts.resetAuthenticator) {
        await c.query("update user_credentials set totp_secret_enc = null, totp_enabled_at = null, totp_last_step = null where user_id = $1", [userId]);
        await c.query("delete from recovery_codes where user_id = $1", [userId]);
        await c.query("delete from sessions where user_id = $1", [userId]);
      }
      const token = randomToken();
      const expiresAt = this.#at(hours(24 * this.#limits.inviteDays));
      await c.query("insert into user_invites (token_hash, user_id, created_by, created_at, expires_at) values ($1, $2, $3, $4, $5)", [
        sha256Hex(token),
        userId,
        opts.createdBy ?? null,
        this.#at(),
        expiresAt,
      ]);
      return { userId, token, expiresAt };
    });
  }

  /**
   * A tenant admin adds a person (member.invite). Only a NEW user gets an invite link: for an existing account it
   * returns no token, so a tenant admin can never obtain a link that sets someone else's password (that stays with
   * the operator's createInvite). The person then sees the new tenant when they sign in.
   */
  async inviteToTenant(email: string, displayName: string, createdBy: string): Promise<{ userId: string; created: boolean; token?: string; expiresAt?: Date }> {
    const normalized = email.trim().toLowerCase();
    const existing = (await this.#pool.query<{ id: string }>("select id from users where email = $1", [normalized])).rows[0];
    if (existing) return { userId: existing.id, created: false };
    return { ...(await this.createInvite(normalized, displayName, { createdBy })), created: true };
  }

  /** The invitee sets a password. All their sessions end; they then sign in normally. */
  async acceptInvite(token: string, password: string): Promise<void> {
    await this.#tx(async (c) => {
      const inv = (
        await c.query<{ user_id: string; email: string; expires_at: Date; used_at: Date | null }>(
          `select i.user_id, u.email, i.expires_at, i.used_at from user_invites i join users u on u.id = i.user_id
           where i.token_hash = $1 for update of i`,
          [sha256Hex(token)],
        )
      ).rows[0];
      if (!inv || inv.used_at || inv.expires_at.getTime() <= this.#now()) throw new TerrError("forbidden", "invite is invalid or expired");
      const problems = checkPasswordPolicy(password, inv.email);
      if (problems.length > 0) throw new TerrError("validation_failed", "password does not meet the policy", problems);
      await c.query(
        "update user_credentials set password_hash = $2, password_changed_at = $3, failed_attempts = 0, locked_until = null where user_id = $1",
        [inv.user_id, await hashPassword(password), this.#at()],
      );
      await c.query("update user_invites set used_at = $2 where token_hash = $1", [sha256Hex(token), this.#at()]);
      await c.query("update user_invites set used_at = $2 where user_id = $1 and used_at is null", [inv.user_id, this.#at()]);
      await c.query("delete from sessions where user_id = $1", [inv.user_id]);
    });
  }
}
