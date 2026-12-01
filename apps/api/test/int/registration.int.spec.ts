import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import type { Session } from '@docs/shared/schemas/auth';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient, type Client } from '../attacker/client';
import { PASSWORD, registerUser, verificationToken } from '../attacker/fx';

let ctx: WorkerContext;
let api: RunningApi;
const anon = () => createClient(api.baseUrl);
const freshEmail = (name = 'new') => `${name}-${randomUUID().slice(0, 8)}@example.test`;
const register = (c: Client, email: string, over: { name?: string; password?: string } = {}) => c.post('/api/auth/register', { email, password: PASSWORD, name: 'Ann', ...over });
const verify = (token: string, c: Client = anon(), password = PASSWORD) => c.post<Session>('/api/auth/verify-email', { token, password });
const usersWith = async (email: string) => (await api.core.pool.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE email = $1', [email])).rows;
const mailsFor = async (email: string) => (await api.core.pool.query<{ payload: { token: string | null } }>("SELECT payload FROM outbox WHERE kind = 'verify-email' AND payload->>'email' = $1 ORDER BY id", [email])).rows;
const expectError = (res: { status: number; body: unknown }, status: number, code: string) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorResponseSchema.parse(res.body).error.code).toBe(code);
};

beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx);
});
afterAll(async () => {
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

describe('registration by email', () => {
  it('somebody who registered another person\'s address cannot have that person activate it: the link also needs the password', async () => {
    const email = freshEmail('victim');
    await register(anon(), email, { password: 'attacker-chosen-pass' });
    const token = (await mailsFor(email))[0]?.payload.token ?? '';
    expectError(await verify(token, anon(), 'whatever-the-victim-types'), 401, 'TOKEN_INVALID');
    expect(await usersWith(email)).toEqual([]);
    expect((await verify(token, anon(), 'attacker-chosen-pass')).status).toBe(200); // only its author can, and the link still works for them
  });

  it('a confirmation link allows only a few password checks, then has to be asked for again', async () => {
    const email = freshEmail('guess');
    await register(anon(), email);
    const token = (await mailsFor(email))[0]?.payload.token ?? '';
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push((await verify(token, anon(), `guess-${i}-xxxxxx`)).status);
    expect(tries).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await verify(token)).status).toBe(429); // even the right password: the link is used up
  });


  it('creates nothing until the address is proven, then signs the person in with a hardened cookie', async () => {
    const c = anon();
    const email = freshEmail();
    const res = await register(c, email.toUpperCase(), { name: ' Ann ' });
    expect([res.status, res.body]).toEqual([202, { status: 'verification_sent' }]);
    expect(res.setCookie).toEqual([]);
    expect(await usersWith(email)).toEqual([]);
    expectError(await c.post('/api/auth/login', { email, password: PASSWORD }), 401, 'INVALID_CREDENTIALS');

    const session = await verify(await verificationToken(api.baseUrl, email), c);
    expect(session.status).toBe(200);
    expect(session.body.user).toMatchObject({ email, name: 'Ann', isServiceAdmin: false });
    const cookie = session.setCookie.find((x) => x.startsWith('refresh='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/auth/);
    expect((await c.as(session.body.accessToken).get<{ email: string }>('/api/me')).body.email).toBe(email);
    expect((await c.post('/api/auth/refresh')).status).toBe(200);
    expect((await anon().post('/api/auth/login', { email, password: PASSWORD })).status).toBe(200);
  });

  it('answers the same for a taken address, and tells only its owner by mail (without a token)', async () => {
    const u = await registerUser(api.baseUrl);
    const free = freshEmail();
    const [taken, unused] = [await register(anon(), u.email.toUpperCase(), { name: 'Mallory' }), await register(anon(), free)];
    expect([taken.status, taken.body]).toEqual([unused.status, unused.body]);
    expect(Object.keys(taken.headers).sort()).toEqual(Object.keys(unused.headers).sort());
    const mails = await mailsFor(u.email);
    expect(mails.at(-1)?.payload.token).toBeNull();
    expect((await usersWith(u.email)).map((x) => x.name)).toEqual([u.name]);
  });

  it('takes about as long for a taken address as for a free one', async () => {
    const u = await registerUser(api.baseUrl);
    const times = async (email: () => string) => {
      const ms: number[] = [];
      for (let i = 0; i < 7; i++) ms.push((await register(anon(), email())).ms);
      return [...ms].sort((a, b) => a - b)[3] ?? 0;
    };
    const taken = await times(() => u.email);
    const unused = await times(() => freshEmail());
    expect(taken).toBeGreaterThan(unused * 0.3); // a taken address still pays for the password hash
  });

  it('of 10 parallel verifications of one token exactly one creates the account', async () => {
    const email = freshEmail('race');
    await register(anon(), email);
    const token = await verificationToken(api.baseUrl, email);
    const results = await Promise.all(Array.from({ length: 10 }, () => verify(token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    // the others are refused: the link is used up, or (past 5 checks at once) the link's attempts are
    for (const r of results.filter((x) => x.status !== 200)) expect([401, 429]).toContain(r.status);
    expect(await usersWith(email)).toHaveLength(1);
  });

  it('two pending registrations of one address: the first one verified wins, the other link is dead', async () => {
    const email = freshEmail('two');
    await register(anon(), email, { name: 'First', password: 'first-password-1' });
    await register(anon(), email, { name: 'Second', password: 'second-password-2' });
    const tokens = (await mailsFor(email)).map((m) => m.payload.token ?? '');
    expect(new Set(tokens).size).toBe(2);
    expect((await verify(tokens[0] ?? '', anon(), 'first-password-1')).status).toBe(200);
    expectError(await verify(tokens[1] ?? '', anon(), 'second-password-2'), 401, 'TOKEN_INVALID');
    expect((await usersWith(email)).map((x) => x.name)).toEqual(['First']);
    expectError(await anon().post('/api/auth/login', { email, password: 'second-password-2' }), 401, 'INVALID_CREDENTIALS');

    const raced = freshEmail('two-race');
    await Promise.all([register(anon(), raced), register(anon(), raced)]);
    const both = await Promise.all((await mailsFor(raced)).map((m) => verify(m.payload.token ?? '')));
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it('unknown, used and expired tokens are all TOKEN_INVALID', async () => {
    expectError(await verify('x'.repeat(43)), 401, 'TOKEN_INVALID');
    const email = freshEmail('late');
    await register(anon(), email);
    const token = await verificationToken(api.baseUrl, email);
    const ms = (api.core.env.VERIFY_EMAIL_TTL_SEC + 1) * 1000;
    api.core.offsetClock?.advance(ms);
    try {
      expectError(await verify(token), 401, 'TOKEN_INVALID');
    } finally {
      api.core.offsetClock?.advance(-ms);
    }
    expect(await usersWith(email)).toEqual([]);
    expect((await verify(token)).status).toBe(200);
    expectError(await verify(token), 401, 'TOKEN_INVALID');
  });

  it('stores neither the password nor the token in the clear', async () => {
    const email = freshEmail('hash');
    await register(anon(), email);
    const token = await verificationToken(api.baseUrl, email);
    const row = (await api.core.pool.query('SELECT * FROM pending_registrations WHERE email = $1', [email])).rows[0] as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(PASSWORD);
    expect(String(row.password_hash)).toMatch(/^\$argon2id\$/);
  });

  it('an allow-listed address becomes a service admin only once it is proven', async () => {
    const email = 'admin@example.test';
    await register(anon(), email);
    expect(await usersWith(email)).toEqual([]);
    const session = await verify(await verificationToken(api.baseUrl, email));
    expect(session.body.user.isServiceAdmin).toBe(true);
  });
});

describe('test support routes', () => {
  it('do not exist unless TEST_HOOKS=1, and the clock route only exists with a controlled clock', async () => {
    const off = await startApi(ctx, { TEST_HOOKS: '0' });
    try {
      const c = createClient(off.baseUrl);
      expect((await c.get('/api/test/verification-token?email=a@example.test')).status).toBe(404);
      expect((await c.post('/api/test/clock/advance', { ms: 1 })).status).toBe(404);
      expect((await c.get(`/api/test/doc/${randomUUID()}`)).status).toBe(404);
    } finally {
      await off.close();
    }
    const realTime = await startApi(ctx, { CLOCK_MODE: 'system' });
    try {
      const c = createClient(realTime.baseUrl);
      const email = freshEmail('sys');
      await register(c, email);
      expect((await c.get<{ token: string }>(`/api/test/verification-token?email=${encodeURIComponent(email)}`)).body.token).toMatch(/^[\w-]{43}$/);
      expect((await c.post('/api/test/clock/advance', { ms: 1 })).status).toBe(404);
    } finally {
      await realTime.close();
    }
  });

  it('answers NOT_FOUND for an address without a pending mail', async () => {
    expectError(await anon().get('/api/test/verification-token?email=nobody@example.test'), 404, 'NOT_FOUND');
  });
});
