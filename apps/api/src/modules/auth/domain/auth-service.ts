import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { fromPg, withTransaction } from '@docs/db/queryable';
import { ok } from '@docs/shared/result/result';
import type { LoginInput, RegisterInput, Session, User } from '@docs/shared/schemas/auth';
import { ipBucket } from '../../../common/client-ip';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import type { Limiter } from '../../limits/limiter';
import { perWindow } from '../../limits/token-bucket';
import * as repo from '../repo/auth.repo';
import type { PasswordHasher } from './passwords';
import { newOpaqueToken, sha256Hex, type AccessTokens } from './tokens';

export type AuthConfig = {
  readonly refreshTtlSec: number;
  readonly resetTtlSec: number;
  readonly loginFailuresPerAccountIp: number;
  readonly loginWindowSec: number;
  readonly registerPerHour: number;
  readonly ipLoginPerMin: number;
  readonly ipResetPerHour: number;
  readonly adminEmails: ReadonlySet<string>;
};

export type AuthDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly hasher: PasswordHasher;
  readonly tokens: AccessTokens;
  readonly limiter: Limiter;
  readonly config: AuthConfig;
};

export type Issued = { readonly session: Session; readonly refreshToken: string; readonly refreshMaxAgeSec: number };

const toUser = (u: repo.UserRow): User => ({ id: u.id, email: u.email, name: u.name, isServiceAdmin: u.is_service_admin });
const PG_UNIQUE_VIOLATION = '23505';
const isUniqueViolation = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { code?: unknown }).code === PG_UNIQUE_VIOLATION;

const rateLimited = (retryAfterMs: number): Outcome<never> =>
  fail('RATE_LIMITED', 'Too many attempts. Try again later.', { retryAfterMs });
const badCredentials = (): Outcome<never> => fail('INVALID_CREDENTIALS', 'Email or password is incorrect');

export const createAuthService = (d: AuthDeps) => {
  const q = fromPg(d.pool);
  const c = d.config;

  const issue = async (db: ReturnType<typeof fromPg>, user: repo.UserRow, familyId: string): Promise<Issued> => {
    const now = d.clock.now();
    const refresh = newOpaqueToken();
    await repo.insertRefreshToken(db, {
      id: randomUUID(), userId: user.id, familyId, tokenHash: refresh.hash, expiresAt: new Date(now.getTime() + c.refreshTtlSec * 1000), now,
    });
    const accessToken = await d.tokens.sign({ userId: user.id, sessionId: familyId });
    return { session: { accessToken, user: toUser(user) }, refreshToken: refresh.token, refreshMaxAgeSec: c.refreshTtlSec };
  };

  const register = async (input: RegisterInput, ip: string): Promise<Outcome<Issued>> => {
    const gate = await d.limiter.consume(`register:${ipBucket(ip)}`, perWindow(c.registerPerHour, 3600));
    if (!gate.allowed) return rateLimited(gate.retryAfterMs);
    const passwordHash = await d.hasher.hash(input.password);
    const user: repo.UserRow = { id: randomUUID(), email: input.email, name: input.name, password_hash: passwordHash, is_service_admin: c.adminEmails.has(input.email) };
    try {
      return await withTransaction(d.pool, async (tx) => {
        await repo.insertUser(tx, { id: user.id, email: user.email, name: user.name, passwordHash, isServiceAdmin: user.is_service_admin, now: d.clock.now() });
        return ok(await issue(tx, user, randomUUID()));
      });
    } catch (e) {
      if (isUniqueViolation(e)) return fail('EMAIL_TAKEN', 'An account with this email already exists', { details: [{ field: 'email', code: 'EMAIL_TAKEN', message: 'An account with this email already exists' }] });
      throw e;
    }
  };

  /**
   * Failed logins are counted per (account, IP) and per IP only. An attacker who hammers a victim's
   * email therefore locks out only their own address for that account; the victim, on another IP,
   * is never affected. There is no account-wide lock.
   */
  const login = async (input: LoginInput, ip: string): Promise<Outcome<Issued>> => {
    const bucket = ipBucket(ip);
    const ipGate = await d.limiter.consume(`login:ip:${bucket}`, perWindow(c.ipLoginPerMin, 60));
    if (!ipGate.allowed) return rateLimited(ipGate.retryAfterMs);

    const lockKey = `login:fail:${sha256Hex(input.email)}:${bucket}`;
    const failures = await d.limiter.failures.count(lockKey);
    if (failures.count >= c.loginFailuresPerAccountIp) return rateLimited(failures.ttlMs);

    const user = await repo.findUserByEmail(q, input.email);
    const valid = user ? await d.hasher.verify(user.password_hash, input.password) : await d.hasher.verifyDummy(input.password);
    if (!user || !valid) {
      await d.limiter.failures.record(lockKey, c.loginWindowSec * 1000);
      return badCredentials();
    }
    await d.limiter.failures.clear(lockKey);
    return ok(await issue(q, user, randomUUID()));
  };

  /** Rotates the refresh token. Presenting an already-used token means theft: the whole family is revoked. */
  const refresh = async (presented: string | undefined): Promise<Outcome<Issued>> => {
    if (!presented) return fail('TOKEN_INVALID', 'Refresh token is missing');
    const hash = sha256Hex(presented);
    const now = d.clock.now();
    return withTransaction(d.pool, async (tx): Promise<Outcome<Issued>> => {
      const row = await repo.lockRefreshByHash(tx, hash);
      if (!row || row.revoked_at) return fail('TOKEN_INVALID', 'Refresh token is invalid');
      if (row.used_at) {
        await repo.revokeFamily(tx, row.family_id, now);
        return fail('REFRESH_REUSED', 'This refresh token was already used; the session was ended');
      }
      if (row.expires_at.getTime() <= now.getTime()) return fail('TOKEN_EXPIRED', 'Refresh token has expired');
      const user = await repo.findUserById(tx, row.user_id);
      if (!user) return fail('TOKEN_INVALID', 'Refresh token is invalid');
      await repo.markRefreshUsed(tx, row.id, now);
      return ok(await issue(tx, user, row.family_id));
    });
  };

  const logout = async (refreshToken: string | undefined, sessionId: string | undefined): Promise<void> => {
    const family = refreshToken ? await repo.familyOfToken(q, sha256Hex(refreshToken)) : sessionId;
    if (family) await repo.revokeFamily(q, family, d.clock.now());
  };

  /** The caller of every protected route. Verifies the signature and that the session is still alive. */
  const authenticate = async (accessToken: string): Promise<Outcome<AuthUser>> => {
    const claims = await d.tokens.verify(accessToken);
    if (!claims.ok) return fail(claims.error === 'EXPIRED' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID', 'Access token is not valid');
    const user = await repo.loadSessionUser(q, claims.value.userId, claims.value.sessionId);
    if (!user) return fail('TOKEN_INVALID', 'Access token is not valid');
    return ok({ id: user.id, email: user.email, name: user.name, isServiceAdmin: user.is_service_admin, sessionId: claims.value.sessionId });
  };

  /** Always answers the same way, whether or not the account exists. */
  const requestPasswordReset = async (email: string, ip: string): Promise<Outcome<null>> => {
    const gate = await d.limiter.consume(`reset:ip:${ipBucket(ip)}`, perWindow(c.ipResetPerHour, 3600));
    if (!gate.allowed) return rateLimited(gate.retryAfterMs);
    const user = await repo.findUserByEmail(q, email);
    if (user) {
      const now = d.clock.now();
      const t = newOpaqueToken();
      await withTransaction(d.pool, async (tx) => {
        await repo.insertPasswordReset(tx, { userId: user.id, tokenHash: t.hash, expiresAt: new Date(now.getTime() + c.resetTtlSec * 1000), now });
        await enqueueOutbox(tx, { kind: 'password-reset-email', dedupeKey: t.hash, payload: { userId: user.id, token: t.token }, runAfter: now, now });
      });
    }
    return ok(null);
  };

  const confirmPasswordReset = async (token: string, password: string): Promise<Outcome<null>> => {
    const hash = sha256Hex(token);
    const now = d.clock.now();
    const newHash = await d.hasher.hash(password);
    return withTransaction(d.pool, async (tx): Promise<Outcome<null>> => {
      const row = await repo.lockReset(tx, hash);
      if (!row || row.used_at || row.expires_at.getTime() <= now.getTime()) return fail('TOKEN_INVALID', 'This reset link is invalid or has expired');
      await repo.markResetUsed(tx, row.id, now);
      await repo.setPassword(tx, row.user_id, newHash);
      await repo.revokeAllForUser(tx, row.user_id, now);
      return ok(null);
    });
  };

  const me = async (userId: string): Promise<Outcome<User>> => {
    const u = await repo.findUserById(q, userId);
    return u ? ok(toUser(u)) : fail('NOT_FOUND', 'User not found');
  };

  return { register, login, refresh, logout, authenticate, requestPasswordReset, confirmPasswordReset, me };
};

export type AuthService = ReturnType<typeof createAuthService>;
