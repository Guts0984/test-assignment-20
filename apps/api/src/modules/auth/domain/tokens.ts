import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, errors, jwtVerify } from 'jose';
import { err, ok, type Result } from '@docs/shared/result/result';
import type { Clock } from '../../../common/clock';

const ISSUER = 'docs-api';
const AUDIENCE = 'docs';

export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

/** A high-entropy opaque token (refresh, reset, invitation, public link). Only its hash is stored. */
export const newOpaqueToken = (): { readonly token: string; readonly hash: string } => {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256Hex(token) };
};

export type AccessClaims = { readonly userId: string; readonly sessionId: string };
export type AccessError = 'INVALID' | 'EXPIRED';

export type AccessTokens = {
  readonly sign: (c: AccessClaims) => Promise<string>;
  readonly verify: (token: string) => Promise<Result<AccessClaims, AccessError>>;
};

export const createAccessTokens = (opts: { secret: string; ttlSec: number; clock: Clock }): AccessTokens => {
  const key = new TextEncoder().encode(opts.secret);
  return {
    sign: async (c) => {
      const iat = Math.floor(opts.clock.now().getTime() / 1000);
      return new SignJWT({ sid: c.sessionId })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(c.userId)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt(iat)
        .setExpirationTime(iat + opts.ttlSec)
        .sign(key);
    },
    verify: async (token) => {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
          issuer: ISSUER,
          audience: AUDIENCE,
          currentDate: opts.clock.now(),
          requiredClaims: ['sub', 'exp', 'iat', 'sid'],
        });
        const sid = payload.sid;
        if (typeof payload.sub !== 'string' || typeof sid !== 'string') return err('INVALID');
        return ok({ userId: payload.sub, sessionId: sid });
      } catch (e) {
        return err(e instanceof errors.JWTExpired ? 'EXPIRED' : 'INVALID');
      }
    },
  };
};
