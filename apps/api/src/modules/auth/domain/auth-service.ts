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
  readonly refreshGraceSec: number;
  readonly resetTtlSec: number;
  readonly verifyTtlSec: number;
  readonly mailsPerRecipientPerHour: number;
  readonly loginFailuresPerAccountIp: number;
  readonly loginWindowSec: number;
  readonly registerPerHour: number;
  readonly ipLoginPerMin: number;
  readonly ipResetPerHour: number;
  readonly ipVerifyPerHour: number;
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

const rateLimited = (retryAfterMs: number): Outcome<never> =>
  fail('RATE_LIMITED', 'Too many attempts. Try again later.', { retryAfterMs });
const badCredentials = (): Outcome<never> => fail('INVALID_CREDENTIALS', 'Email or password is incorrect');

export const createAuthService = (d: AuthDeps) => {
  const q = fromPg(d.pool);
  const c = d.config;

  /** One address receives a bounded number of mails of one kind. Above it the mail is dropped silently: the answer never shows it. */
  /**
   * One address receives a bounded number of mails of one kind from one requesting address. Counting per recipient alone
   * would let anyone who knows an address block the mails its owner asks for; this way an attacker only uses up their own share.
   */
  const mayMail = async (kind: 'verify' | 'reset', email: string, ip: string): Promise<boolean> =>
    (await d.limiter.consume(`mail:${kind}:${sha256Hex(email)}:${ipBucket(ip)}`, perWindow(c.mailsPerRecipientPerHour, 3600))).allowed;

  const issue = async (db: ReturnType<typeof fromPg>, user: repo.UserRow, familyId: string): Promise<Issued> => {
    const now = d.clock.now();
    const refresh = newOpaqueToken();
    await repo.insertRefreshToken(db, {
      id: randomUUID(), userId: user.id, familyId, tokenHash: refresh.hash, expiresAt: new Date(now.getTime() + c.refreshTtlSec * 1000), now,
    });
    const accessToken = await d.tokens.sign({ userId: user.id, sessionId: familyId });
    return { session: { accessToken, user: toUser(user) }, refreshToken: refresh.token, refreshMaxAgeSec: c.refreshTtlSec };
  };

  /**
   * Nothing exists until the address is proven. The answer, and the work behind it (one hash, one small transaction),
   * are the same whether or not the address has an account; only the mail differs, and only its owner reads that.
   */
  const register = async (input: RegisterInput, ip: string): Promise<Outcome<null>> => {
    const gate = await d.limiter.consume(`register:${ipBucket(ip)}`, perWindow(c.registerPerHour, 3600));
    if (!gate.allowed) return rateLimited(gate.retryAfterMs);
    const passwordHash = await d.hasher.hash(input.password);
    if (!(await mayMail('verify', input.email, ip))) return ok(null);
    const now = d.clock.now();
    const t = newOpaqueToken();
    await withTransaction(d.pool, async (tx) => {
      const taken = (await repo.findUserByEmail(tx, input.email)) !== undefined;
      if (!taken) {
        await repo.insertPendingRegistration(tx, { email: input.email, name: input.name, passwordHash, tokenHash: t.hash, expiresAt: new Date(now.getTime() + c.verifyTtlSec * 1000), now });
      }
      await enqueueOutbox(tx, { kind: 'verify-email', dedupeKey: t.hash, payload: { email: input.email, token: taken ? null : t.token }, runAfter: now, now });
    });
    return ok(null);
  };

  /** The token works once. If somebody else proved the same address first, this registration is worth nothing. */
  /**
   * Opening the link is not enough: the password chosen at registration must be entered too. Otherwise somebody could
   * register another person's address with their own password and wait for that person to click the link.
   */
  const verifyEmail = async (token: string, password: string, ip: string): Promise<Outcome<Issued>> => {
    // checking the password is expensive: an address gets a bounded number of checks, and a link 5 wrong passwords
    const perIp = await d.limiter.consume(`verify:ip:${ipBucket(ip)}`, perWindow(c.ipVerifyPerHour, 3600));
    if (!perIp.allowed) return rateLimited(perIp.retryAfterMs);
    const linkKey = `verify:link:${sha256Hex(token)}`;
    const attempt = await d.limiter.failures.reserve(linkKey, 5, 3_600_000);
    if (!attempt.allowed) return rateLimited(attempt.retryAfterMs);
    const result = await withTransaction(d.pool, async (tx): Promise<Outcome<Issued>> => {
      const now = d.clock.now();
      const pending = await repo.findPendingRegistration(tx, sha256Hex(token), now);
      if (!pending || !(await d.hasher.verify(pending.password_hash, password))) return fail('TOKEN_INVALID', 'This confirmation link or password is not valid');
      const p = await repo.takePendingRegistration(tx, sha256Hex(token), now);
      const user: repo.UserRow | undefined = p && { id: randomUUID(), email: p.email, name: p.name, password_hash: p.password_hash, is_service_admin: c.adminEmails.has(p.email) };
      if (!user || !(await repo.insertUser(tx, { id: user.id, email: user.email, name: user.name, passwordHash: user.password_hash, isServiceAdmin: user.is_service_admin, now }))) {
        return fail('TOKEN_INVALID', 'This confirmation link is invalid or has expired');
      }
      return ok(await issue(tx, user, randomUUID()));
    });
    // only a wrong password counts against the link
    if (result.ok) await d.limiter.failures.clear(linkKey);
    else if (result.error.code !== 'TOKEN_INVALID') await d.limiter.failures.release(linkKey);
    return result;
  };

  /**
   * Failed logins are counted per (account, IP) and per IP only. An attacker who hammers a victim's
   * email therefore locks out only their own address for that account; the victim, on another IP,
   * is never affected. There is no account-wide lock. Once the failures of an address are used up, even the right
   * password is refused from it until the window ends.
   */
  const login = async (input: LoginInput, ip: string): Promise<Outcome<Issued>> => {
    const bucket = ipBucket(ip);
    const ipGate = await d.limiter.consume(`login:ip:${bucket}`, perWindow(c.ipLoginPerMin, 60));
    if (!ipGate.allowed) return rateLimited(ipGate.retryAfterMs);

    const lockKey = `login:fail:${sha256Hex(input.email)}:${bucket}`;
    const attempt = await d.limiter.failures.reserve(lockKey, c.loginFailuresPerAccountIp, c.loginWindowSec * 1000);
    if (!attempt.allowed) return rateLimited(attempt.retryAfterMs);

    const check = async (): Promise<repo.UserRow | undefined> => {
      const user = await repo.findUserByEmail(q, input.email);
      const valid = user ? await d.hasher.verify(user.password_hash, input.password) : await d.hasher.verifyDummy(input.password);
      return valid ? user : undefined;
    };
    const user = await check().catch(async (e: unknown) => {
      await d.limiter.failures.release(lockKey);
      throw e;
    });
    if (!user) return badCredentials();
    await d.limiter.failures.clear(lockKey);
    return ok(await issue(q, user, randomUUID()));
  };

  /**
   * Rotates the refresh token. The same token again within a few seconds of its FIRST use is a race (two tabs, a retried
   * request): it gets a token of its own in the same family, and the window is not extended by it. Any later use means
   * theft: the whole family is revoked. A family that has ended stays ended, grace or not.
   */
  const refresh = async (presented: string | undefined): Promise<Outcome<Issued>> => {
    if (!presented) return fail('TOKEN_INVALID', 'Refresh token is missing');
    const hash = sha256Hex(presented);
    const now = d.clock.now();
    return withTransaction(d.pool, async (tx): Promise<Outcome<Issued>> => {
      const row = await repo.lockRefreshByHash(tx, hash);
      if (!row || row.family_revoked) return fail('TOKEN_INVALID', 'Refresh token is invalid');
      // A second use is a race between two tabs only if it is the first one and comes quickly; anything else is theft.
      if (row.used_at && (row.grace_used_at !== null || now.getTime() - row.used_at.getTime() >= c.refreshGraceSec * 1000)) {
        await repo.revokeFamily(tx, row.family_id, now);
        return fail('REFRESH_REUSED', 'This refresh token was already used; the session was ended');
      }
      if (row.expires_at.getTime() <= now.getTime()) return fail('TOKEN_EXPIRED', 'Refresh token has expired');
      const user = await repo.findUserById(tx, row.user_id);
      if (!user) return fail('TOKEN_INVALID', 'Refresh token is invalid');
      if (row.used_at) await repo.markRefreshGraceUsed(tx, row.id, now);
      else await repo.markRefreshUsed(tx, row.id, now);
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
    if (user && (await mayMail('reset', email, ip))) {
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

  return { register, verifyEmail, login, refresh, logout, authenticate, requestPasswordReset, confirmPasswordReset, me };
};

export type AuthService = ReturnType<typeof createAuthService>;
