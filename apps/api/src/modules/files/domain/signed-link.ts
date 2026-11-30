import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const claimsSchema = z.object({ k: z.enum(['file', 'export']), id: z.uuid(), u: z.uuid(), exp: z.number().int() });
export type LinkClaims = Readonly<{ kind: 'file' | 'export'; id: string; userId: string; expiresAtMs: number }>;

const mac = (secret: string, body: string): Buffer => createHmac('sha256', secret).update(body).digest();

/** `<claims>.<hmac>` in base64url. The link names one object and the user it was issued to, and expires. */
export const signLink = (secret: string, c: LinkClaims): string => {
  const body = Buffer.from(JSON.stringify({ k: c.kind, id: c.id, u: c.userId, exp: c.expiresAtMs })).toString('base64url');
  return `${body}.${mac(secret, body).toString('base64url')}`;
};

export const verifyLink = (secret: string, token: string, nowMs: number): LinkClaims | undefined => {
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return undefined;
  const given = Buffer.from(sig, 'base64url');
  const expected = mac(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  try {
    const parsed = claimsSchema.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    if (!parsed.success || parsed.data.exp <= nowMs) return undefined;
    return { kind: parsed.data.k, id: parsed.data.id, userId: parsed.data.u, expiresAtMs: parsed.data.exp };
  } catch {
    return undefined;
  }
};
