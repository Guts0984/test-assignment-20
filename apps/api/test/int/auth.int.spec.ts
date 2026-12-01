import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import type { Session } from '@docs/shared/schemas/auth';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient } from '../attacker/client';
import { PASSWORD, registerUser } from '../attacker/fx';

let ctx: WorkerContext;
let api: RunningApi;
const anon = () => createClient(api.baseUrl);

beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx);
});
afterAll(async () => {
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const expectError = (res: { status: number; body: unknown }, status: number, code: string) => {
  expect(res.status).toBe(status);
  const parsed = errorResponseSchema.safeParse(res.body);
  expect(parsed.success, JSON.stringify(res.body)).toBe(true);
  expect(parsed.data?.error.code).toBe(code);
};

describe('registration (the rest is in registration.int.spec.ts)', () => {
  it('rejects bad input with field details, and extra or privileged fields (mass assignment)', async () => {
    const base = { email: 'ok@example.test', password: PASSWORD, name: 'Ok' };
    for (const bad of [
      { ...base, email: 'not-an-email' },
      { ...base, password: 'short' },
      { ...base, name: '' },
      { ...base, isServiceAdmin: true },
      { ...base, role: 'owner', id: randomUUID() },
      JSON.parse('{"email":"a@example.test","password":"correct-horse-battery","name":"x","__proto__":{"isServiceAdmin":true}}') as unknown,
      {},
      [],
    ]) {
      expectError(await anon().post('/api/auth/register', bad), 400, 'VALIDATION_FAILED');
    }
    expectError(await anon().post('/api/auth/register', null, { rawBody: 'null' }), 400, 'MALFORMED_BODY'); // not an object
  });
});

describe('login', () => {
  it('works, and wrong password and unknown account are indistinguishable', async () => {
    const u = await registerUser(api.baseUrl);
    expect((await anon().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
    const wrong = await anon().post('/api/auth/login', { email: u.email, password: 'wrong-password-x' });
    const unknown = await anon().post('/api/auth/login', { email: `nobody-${randomUUID().slice(0, 6)}@example.test`, password: 'wrong-password-x' });
    expectError(wrong, 401, 'INVALID_CREDENTIALS');
    expectError(unknown, 401, 'INVALID_CREDENTIALS');
    expect(wrong.body).toEqual(unknown.body);
    expect(unknown.ms).toBeGreaterThan(wrong.ms * 0.25); // an unknown account still pays for a hash
  });

  it('is case-insensitive on email', async () => {
    const u = await registerUser(api.baseUrl);
    expect((await anon().post('/api/auth/login', { email: u.email.toUpperCase(), password: PASSWORD })).status).toBe(200);
  });
});

describe('access tokens', () => {
  const key = (s: string) => new TextEncoder().encode(s);
  const claims = async (secret: string, over: { sub?: string; sid?: string; iat?: number; exp?: number; nbf?: number; aud?: string; iss?: string; alg?: string } = {}) => {
    const iat = over.iat ?? Math.floor(Date.now() / 1000);
    let jwt = new SignJWT({ ...(over.sid === undefined ? {} : { sid: over.sid }) })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(iat)
      .setExpirationTime(over.exp ?? iat + 600)
      .setIssuer(over.iss ?? 'docs-api')
      .setAudience(over.aud ?? 'docs');
    if (over.sub) jwt = jwt.setSubject(over.sub);
    if (over.nbf) jwt = jwt.setNotBefore(over.nbf);
    return jwt.sign(key(secret));
  };
  const secret = () => api.core.env.JWT_ACCESS_SECRET;
  const status = async (token: string) => (await anon().get('/api/me', { token })).status;

  it('rejects tampered, unsigned, foreign and malformed tokens', async () => {
    const u = await registerUser(api.baseUrl);
    const [h = '', p = '', s = ''] = u.token.split('.');
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<string, unknown>;
    const forgedPayload = Buffer.from(JSON.stringify({ ...payload, sub: randomUUID() })).toString('base64url');
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
    for (const t of [`${h}.${forgedPayload}.${s}`, none, `${h}.${p}.`, u.token.slice(0, -4), 'garbage', '', 'a.b.c']) {
      expect(await status(t), t.slice(0, 30)).toBe(401);
    }
    expect(await status(await claims('another-secret-another-secret-0123456789', { sub: u.id, sid: randomUUID() }))).toBe(401);
  });

  it('rejects wrong audience or issuer, missing claims, not-yet-valid and expired tokens', async () => {
    const u = await registerUser(api.baseUrl);
    const sid = (await api.core.pool.query<{ family_id: string }>('SELECT family_id FROM refresh_tokens WHERE user_id = $1', [u.id])).rows[0]?.family_id ?? '';
    expect(await status(await claims(secret(), { sub: u.id, sid }))).toBe(200); // control: a correctly built token works
    expect(await status(await claims(secret(), { sub: u.id, sid, aud: 'other' }))).toBe(401);
    expect(await status(await claims(secret(), { sub: u.id, sid, iss: 'other' }))).toBe(401);
    expect(await status(await claims(secret(), { sub: u.id }))).toBe(401); // no session claim
    expect(await status(await claims(secret(), { sid }))).toBe(401); // no subject
    expect(await status(await claims(secret(), { sub: u.id, sid, nbf: Math.floor(Date.now() / 1000) + 3600 }))).toBe(401);
    expect(await status(await claims(secret(), { sub: u.id, sid, iat: 1000, exp: 2000 }))).toBe(401);
  });

  it('a token for a session that does not exist, or belongs to another user, is useless', async () => {
    const a = await registerUser(api.baseUrl);
    const b = await registerUser(api.baseUrl);
    const sidOfB = (await api.core.pool.query<{ family_id: string }>('SELECT family_id FROM refresh_tokens WHERE user_id = $1', [b.id])).rows[0]?.family_id ?? '';
    expect(await status(await claims(secret(), { sub: a.id, sid: randomUUID() }))).toBe(401);
    expect(await status(await claims(secret(), { sub: a.id, sid: sidOfB }))).toBe(401);
  });

  it('expires on the injected clock', async () => {
    const u = await registerUser(api.baseUrl);
    expect(await status(u.token)).toBe(200);
    api.core.offsetClock?.advance((api.core.env.ACCESS_TOKEN_TTL_SEC + 1) * 1000);
    try {
      const res = await anon().get('/api/me', { token: u.token });
      expectError(res, 401, 'TOKEN_EXPIRED');
    } finally {
      api.core.offsetClock?.advance(-(api.core.env.ACCESS_TOKEN_TTL_SEC + 1) * 1000);
    }
  });
});

describe('refresh and logout', () => {
  const session = async () => {
    const u = await registerUser(api.baseUrl, { name: 'S' });
    return { c: u.client, token: u.token, refresh: u.client.cookies.get('refresh') ?? '' };
  };
  const present = (token: string) => {
    const c = anon();
    c.cookies.set('refresh', token);
    return c.post<Session>('/api/auth/refresh').then((res) => ({ res, next: c.cookies.get('refresh') ?? '' }));
  };
  const graceMs = () => api.core.env.REFRESH_REUSE_GRACE_SEC * 1000;
  const after = async (ms: number, run: () => Promise<void>): Promise<void> => {
    api.core.offsetClock?.advance(ms);
    try {
      await run();
    } finally {
      api.core.offsetClock?.advance(-ms);
    }
  };

  it('rotates the refresh token on every use', async () => {
    const s = await session();
    const r = await s.c.post<Session>('/api/auth/refresh');
    expect(r.status).toBe(200);
    expect(s.c.cookies.get('refresh')).not.toBe(s.refresh);
    expect((await s.c.as(r.body.accessToken).get('/api/me')).status).toBe(200);
  });

  it('two tabs refreshing at once both stay signed in; a third use of the same token is theft and ends the session', async () => {
    const s = await session();
    const results = await Promise.all(Array.from({ length: 2 }, () => present(s.refresh)));
    expect(results.map((r) => r.res.status)).toEqual([200, 200]);
    expect(new Set(results.map((r) => r.next)).size).toBe(2);
    for (const r of results) {
      expect((await anon().get('/api/me', { token: r.res.body.accessToken })).status).toBe(200);
      expect((await present(r.next)).res.status).toBe(200);
    }
    const third = await session();
    const two = await Promise.all([present(third.refresh), present(third.refresh)]);
    expect(two.map((r) => r.res.status)).toEqual([200, 200]);
    expect((await present(third.refresh)).res.status).toBe(401);
    expect((await present(two[0]?.next ?? '')).res.status).toBe(401); // the whole session ended
  });

  it('reusing an old refresh token after the grace ends the whole session: the newest token and access token die too', async () => {
    const s = await session();
    const second = await s.c.post<Session>('/api/auth/refresh');
    await after(graceMs() + 1, async () => {
      expectError((await present(s.refresh)).res, 401, 'REFRESH_REUSED');
      expectError(await s.c.post('/api/auth/refresh'), 401, 'TOKEN_INVALID'); // the legitimate holder is logged out as well
      expect((await anon().get('/api/me', { token: second.body.accessToken })).status).toBe(401);
    });
  });

  it('the grace counts from the first use and is not extended by using it', async () => {
    const s = await session();
    expect((await present(s.refresh)).res.status).toBe(200);
    await after(graceMs() - 1000, async () => expect((await present(s.refresh)).res.status).toBe(200));
    await after(graceMs() + 1, async () => expectError((await present(s.refresh)).res, 401, 'REFRESH_REUSED'));
  });

  it('the grace never brings an ended session back: not after logout, not after detected reuse', async () => {
    const s = await session();
    const used = await present(s.refresh);
    expect((await s.c.post('/api/auth/logout')).status).toBe(204);
    expectError((await present(s.refresh)).res, 401, 'TOKEN_INVALID');
    expectError((await present(used.next)).res, 401, 'TOKEN_INVALID');
    expect((await anon().get('/api/me', { token: used.res.body.accessToken })).status).toBe(401);
  });

  it('a refresh racing a logout never leaves a usable session behind', async () => {
    for (let i = 0; i < ctx.stressIterations * 3; i++) {
      const s = await session();
      const [r] = await Promise.all([present(s.refresh), anon().post('/api/auth/logout', undefined, { token: s.token })]);
      if (r.res.status !== 200) continue;
      expect((await anon().get('/api/me', { token: r.res.body.accessToken })).status).toBe(401);
      expectError((await present(r.next)).res, 401, 'TOKEN_INVALID');
    }
  });

  it('rejects a missing, forged or expired refresh token', async () => {
    expectError(await anon().post('/api/auth/refresh'), 401, 'TOKEN_INVALID');
    const forged = anon();
    forged.cookies.set('refresh', 'x'.repeat(43));
    expectError(await forged.post('/api/auth/refresh'), 401, 'TOKEN_INVALID');
    const s = await session();
    api.core.offsetClock?.advance((api.core.env.REFRESH_TOKEN_TTL_SEC + 1) * 1000);
    try {
      expectError(await s.c.post('/api/auth/refresh'), 401, 'TOKEN_EXPIRED');
    } finally {
      api.core.offsetClock?.advance(-(api.core.env.REFRESH_TOKEN_TTL_SEC + 1) * 1000);
    }
  });

  it('after logout the access token and the refresh token are both dead (replay fails)', async () => {
    const s = await session();
    expect((await s.c.post('/api/auth/logout')).status).toBe(204);
    expect((await anon().get('/api/me', { token: s.token })).status).toBe(401);
    const replay = anon();
    replay.cookies.set('refresh', s.refresh);
    expectError(await replay.post('/api/auth/refresh'), 401, 'TOKEN_INVALID');
  });

  it('logout with only a bearer token ends that session', async () => {
    const s = await session();
    expect((await anon().post('/api/auth/logout', undefined, { token: s.token })).status).toBe(204);
    expect((await anon().get('/api/me', { token: s.token })).status).toBe(401);
  });
});

describe('password reset', () => {
  it('answers 202 for known and unknown emails alike, and queues mail only for a real account', async () => {
    const u = await registerUser(api.baseUrl);
    const known = await anon().post('/api/auth/password-reset', { email: u.email });
    const unknown = await anon().post('/api/auth/password-reset', { email: `ghost-${randomUUID().slice(0, 6)}@example.test` });
    expect([known.status, unknown.status]).toEqual([202, 202]);
    expect(known.body).toEqual(unknown.body);
    const queued = await api.core.pool.query("SELECT payload FROM outbox WHERE kind = 'password-reset-email' AND payload->>'userId' = $1", [u.id]);
    expect(queued.rowCount).toBe(1);
  });

  it('resets once, ends every session, and the old password stops working', async () => {
    const u = await registerUser(api.baseUrl);
    await anon().post('/api/auth/password-reset', { email: u.email });
    const row = await api.core.pool.query<{ payload: { token: string } }>("SELECT payload FROM outbox WHERE kind = 'password-reset-email' AND payload->>'userId' = $1", [u.id]);
    const token = row.rows[0]?.payload.token ?? '';
    expect((await anon().post('/api/auth/password-reset/confirm', { token, password: 'a-brand-new-password' })).status).toBe(204);
    expectError(await anon().post('/api/auth/password-reset/confirm', { token, password: 'another-password-12' }), 401, 'TOKEN_INVALID');
    expect((await anon().get('/api/me', { token: u.token })).status).toBe(401);
    expect((await anon().post('/api/auth/login', { email: u.email, password: PASSWORD })).status).toBe(401);
    expect((await anon().post('/api/auth/login', { email: u.email, password: 'a-brand-new-password' })).status).toBe(200);
  });

  it('a reset link expires on the injected clock', async () => {
    const u = await registerUser(api.baseUrl);
    await anon().post('/api/auth/password-reset', { email: u.email });
    const row = await api.core.pool.query<{ payload: { token: string } }>("SELECT payload FROM outbox WHERE kind = 'password-reset-email' AND payload->>'userId' = $1", [u.id]);
    api.core.offsetClock?.advance(3601 * 1000);
    try {
      expectError(await anon().post('/api/auth/password-reset/confirm', { token: row.rows[0]?.payload.token ?? '', password: 'a-brand-new-password' }), 401, 'TOKEN_INVALID');
    } finally {
      api.core.offsetClock?.advance(-3601 * 1000);
    }
  });
});

describe('http edges', () => {
  it('protected routes need a token and answer in the shared error shape', async () => {
    expectError(await anon().get('/api/me'), 401, 'UNAUTHENTICATED');
    expectError(await anon().get('/api/me', { headers: { authorization: 'Basic abc' } }), 401, 'UNAUTHENTICATED');
    expectError(await anon().get('/api/me', { headers: { authorization: 'Bearer ' } }), 401, 'UNAUTHENTICATED');
  });

  it('answers unknown routes, bad JSON, wrong content types and big bodies with stable codes, never a 500', async () => {
    expectError(await anon().get('/api/nope'), 404, 'NOT_FOUND');
    expectError(await anon().post('/api/auth/login', undefined, { rawBody: '{"email": ', headers: { 'content-type': 'application/json' } }), 400, 'MALFORMED_BODY');
    expectError(await anon().post('/api/auth/login', undefined, { rawBody: 'email=a&password=b', headers: { 'content-type': 'application/x-www-form-urlencoded' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    expectError(await anon().post('/api/auth/login', undefined, { rawBody: 'hello', headers: { 'content-type': 'text/plain' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    const big = JSON.stringify({ email: 'a@example.test', password: 'x'.repeat(api.core.env.BODY_LIMIT_BYTES + 10) });
    expectError(await anon().post('/api/auth/login', undefined, { rawBody: big }), 413, 'PAYLOAD_TOO_LARGE');
    expectError(await anon().request('PUT', '/api/auth/login', { body: {} }), 404, 'NOT_FOUND');
  });

  it('sends security headers, no framework banner, and CORS only to allowed origins', async () => {
    const ok = await anon().get('/api/me', { headers: { origin: 'http://localhost:8080' } });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:8080');
    expect(ok.headers['x-powered-by']).toBeUndefined();
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    const evil = await anon().get('/api/me', { headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('serves the API reference at /docs and the document at /docs-json', async () => {
    const page = await anon().get('/docs');
    expect(page.status).toBe(200);
    const doc = await anon().get<{ paths: Record<string, unknown> }>('/docs-json');
    expect(Object.keys(doc.body.paths)).toContain('/api/auth/login');
  });
});
