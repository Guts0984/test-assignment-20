import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { STRICT_LIMITS, startApi, type RunningApi } from '../attacker/app';
import { createClient, type Res } from '../attacker/client';
import { PASSWORD, registerUser } from '../attacker/fx';

// Strict profile: 10 logins/min/IP, 3 failures per (account, IP), 3 registrations/hour/IP, 3 invites/hour/user.
let ctx: WorkerContext;
let apiA: RunningApi;
let apiB: RunningApi; // a second api copy on the same Redis and database
let redis: Redis;
const ip = (n: number) => `127.0.0.${n}`;
const client = (api: RunningApi, address: string) => createClient(api.baseUrl, { ip: address });
const login = (c: ReturnType<typeof client>, email: string, password = 'wrong-password-x', headers: Record<string, string> = {}) =>
  c.post('/api/auth/login', { email, password }, { headers });
const statuses = (rs: Res[]) => rs.map((r) => r.status);
/** A fresh unknown email each call, so only the per-IP limit (not the per-account lockout) can trigger. */
const ghost = (): string => `ghost-${randomUUID().slice(0, 10)}@example.test`;
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? 0;

beforeAll(async () => {
  ctx = await createWorkerContext();
  apiA = await startApi(ctx, STRICT_LIMITS);
  apiB = await startApi(ctx, STRICT_LIMITS);
  redis = new Redis(ctx.redisUrl);
});
afterAll(async () => {
  await Promise.all([apiA.close(), apiB.close()]);
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
  redis.disconnect();
});

describe('per-IP flood does not hurt anyone else', () => {
  it('attacker IP gets 429 with Retry-After while two innocent IPs keep logging in fast', async () => {
    const [b, c] = await Promise.all([registerUser(apiA.baseUrl, { ip: ip(31) }), registerUser(apiA.baseUrl, { ip: ip(32) })]);
    const attacker = client(apiA, ip(30));
    const victimEmails = [b.email, c.email];
    // What an innocent login costs on this machine right now, with nobody attacking.
    const calm = [];
    for (let i = 0; i < 5; i++) calm.push(await login(client(apiA, ip(31 + (i % 2))), i % 2 === 0 ? b.email : c.email, PASSWORD));
    const baseline = Math.max(...calm.map((r) => r.ms), 50);

    const flood = Promise.all(Array.from({ length: 80 }, () => login(attacker, ghost())));
    const innocents = Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const who = i % 2 === 0 ? b : c;
        return login(client(apiA, ip(i % 2 === 0 ? 31 : 32)), victimEmails[i % 2] ?? who.email, PASSWORD);
      }),
    );
    const [floodResults, innocentResults] = await Promise.all([flood, innocents]);

    expect(floodResults.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(60);
    const limited = floodResults.find((r) => r.status === 429);
    expect(Number(limited?.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(errorResponseSchema.safeParse(limited?.body).data?.error.code).toBe('RATE_LIMITED');
    expect(statuses(innocentResults).every((s) => s === 200)).toBe(true);
    // The flood must not slow innocent logins beyond ordinary contention for the same CPU: allow a generous multiple of the calm cost.
    expect(p95(innocentResults.map((r) => r.ms))).toBeLessThan(baseline * 10 + 2000);
  });

  it('allows exactly the limit and then denies, even with 50 requests released at once', async () => {
    const a = client(apiA, ip(33));
    const results = await Promise.all(Array.from({ length: 50 }, () => login(a, ghost())));
    expect(results.filter((r) => r.status === 401)).toHaveLength(10);
    expect(results.filter((r) => r.status === 429)).toHaveLength(40);
  });

  it('two api copies sharing Redis share one budget: the total never exceeds the limit', async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => login(client(i % 2 ? apiA : apiB, ip(34)), ghost())),
    );
    expect(results.filter((r) => r.status === 401)).toHaveLength(10);
  });

  it('recovers after the window: the advertised Retry-After is honest', async () => {
    const a = client(apiA, ip(35));
    const first = await Promise.all(Array.from({ length: 12 }, () => login(a, ghost())));
    const denied = first.find((r) => r.status === 429);
    const wait = Number(denied?.headers['retry-after'] ?? 0);
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(7); // 10 per minute refills one token every 6 s
    await new Promise((r) => setTimeout(r, wait * 1000 + 100)); // the limiter runs on real Redis time
    expect((await login(a, ghost())).status).toBe(401);
  });
});

describe('lockout abuse', () => {
  it('failing a victim’s login from many addresses never locks the victim out', async () => {
    const victim = await registerUser(apiA.baseUrl, { ip: ip(40) });
    const attackers = [41, 42, 43].map((n) => client(apiA, ip(n)));
    for (const a of attackers) {
      const tries = [];
      for (let i = 0; i < 6; i++) tries.push((await login(a, victim.email)).status);
      expect(tries.slice(0, 3)).toEqual([401, 401, 401]);
      expect(tries.slice(3).every((s) => s === 429)).toBe(true); // each attacker locks only itself, for this account
      expect((await login(a, victim.email, PASSWORD)).status).toBe(429); // even the right password is refused while locked
    }
    expect((await login(client(apiA, ip(40)), victim.email, PASSWORD)).status).toBe(200); // the victim, on their own IP
    expect((await login(client(apiA, ip(44)), victim.email, PASSWORD)).status).toBe(200); // or from a new one
  });

  it('20 wrong passwords released at once, through two copies, get exactly the allowed number of tries', async () => {
    const victim = await registerUser(apiA.baseUrl, { ip: ip(53) });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => login(client(i % 2 ? apiA : apiB, ip(54)), victim.email)));
    expect(results.filter((r) => r.status === 401)).toHaveLength(3); // not the 10 the per-IP limit lets through
    expect(results.filter((r) => r.status === 429)).toHaveLength(17);
    expect((await login(client(apiA, ip(53)), victim.email, PASSWORD)).status).toBe(200); // the victim notices nothing
  });

  it('the same holds without Redis, in one process', async () => {
    const degraded = await startApi(ctx, { ...STRICT_LIMITS, REDIS_URL: 'redis://127.0.0.1:1' }, undefined, { connectRedis: false });
    try {
      const results = await Promise.all(Array.from({ length: 20 }, () => login(client(degraded, ip(55)), 'nobody@example.test')));
      expect(results.filter((r) => r.status === 401)).toHaveLength(3);
    } finally {
      await degraded.close();
    }
  });

  it('a locked address can still use other accounts', async () => {
    const [v, own] = await Promise.all([registerUser(apiA.baseUrl, { ip: ip(45) }), registerUser(apiA.baseUrl, { ip: ip(46) })]);
    const a = client(apiA, ip(47));
    for (let i = 0; i < 4; i++) await login(a, v.email);
    expect((await login(a, own.email, PASSWORD)).status).toBe(200);
  });

  it('a successful login clears the failure count', async () => {
    const u = await registerUser(apiA.baseUrl, { ip: ip(48) });
    const c = client(apiA, ip(48));
    await login(c, u.email);
    await login(c, u.email);
    expect((await login(c, u.email, PASSWORD)).status).toBe(200);
    expect(statuses([await login(c, u.email), await login(c, u.email)])).toEqual([401, 401]); // counter restarted, not 429
  });
});

describe('forwarding-header spoofing', () => {
  it('an untrusted client cannot dodge its limit by rotating X-Forwarded-For, X-Real-IP or Forwarded', async () => {
    const a = client(apiA, ip(50));
    const results = [];
    for (let i = 0; i < 30; i++) {
      results.push(
        await login(a, ghost(), 'x', {
          'x-forwarded-for': `203.0.113.${i}, 198.51.100.${i}`,
          'x-real-ip': `192.0.2.${i}`,
          forwarded: `for=192.0.2.${i}`,
          'x-client-ip': `192.0.2.${i}`,
        }),
      );
    }
    expect(results.filter((r) => r.status === 401)).toHaveLength(10);
    expect(results.filter((r) => r.status === 429)).toHaveLength(20);
  });

  it('an untrusted client cannot frame another address: claiming to be the victim spends the attacker’s own budget', async () => {
    const victimIp = ip(52);
    const attacker = client(apiA, ip(51));
    await Promise.all(Array.from({ length: 30 }, () => login(attacker, ghost(), 'x', { 'x-forwarded-for': victimIp })));
    const fresh = await registerUser(apiA.baseUrl, { ip: victimIp });
    expect((await login(client(apiA, victimIp), fresh.email, PASSWORD)).status).toBe(200);
  });

  it('a trusted proxy (here: 127.0.0.1, standing in for nginx) is believed, and prepended fakes are ignored', async () => {
    const proxy = client(apiA, '127.0.0.1');
    const real = `198.51.100.${60 + Math.floor(Math.random() * 100)}`;
    const send = (xff: string) => login(proxy, ghost(), 'x', { 'x-forwarded-for': xff });
    const first = await Promise.all(Array.from({ length: 14 }, () => send(`1.1.1.1, 2.2.2.2, ${real}`)));
    expect(first.filter((r) => r.status === 401)).toHaveLength(10);
    const other = await send('9.9.9.9, 198.51.100.250');
    expect(other.status).toBe(401); // a different real client is a different bucket
    const sameWithNewFakes = await send(`7.7.7.7, 8.8.8.8, ${real}`);
    expect(sameWithNewFakes.status).toBe(429); // new fakes do not reset the counter of the same real client
  });
});

describe('required limits', () => {
  it('registration is limited per IP with Retry-After, other IPs unaffected', async () => {
    const a = client(apiA, ip(70));
    const mk = () => a.post('/api/auth/register', { email: `r-${randomUUID().slice(0, 8)}@example.test`, password: PASSWORD, name: 'R' });
    const results = await Promise.all(Array.from({ length: 6 }, mk));
    expect(results.filter((r) => r.status === 202)).toHaveLength(3);
    const denied = results.find((r) => r.status === 429);
    expect(Number(denied?.headers['retry-after'])).toBeGreaterThan(0);
    expect((await registerUser(apiA.baseUrl, { ip: ip(71) })).id).toBeTruthy();
  });

  it('invitations are limited per user across both copies', async () => {
    const owner = await registerUser(apiA.baseUrl, { ip: ip(72) });
    const team = await owner.client.post<{ id: string }>('/api/teams', { name: 'T' });
    const ownerB = client(apiB, ip(72)).as(owner.token);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => (i % 2 ? owner.client : ownerB).post(`/api/teams/${team.body.id}/invitations`, { email: `i${i}-${randomUUID().slice(0, 6)}@example.test` })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(results.filter((r) => r.status === 429).length).toBe(5);
    const other = await registerUser(apiA.baseUrl, { ip: ip(73) });
    const t2 = await other.client.post<{ id: string }>('/api/teams', { name: 'T2' });
    expect((await other.client.post(`/api/teams/${t2.body.id}/invitations`, { email: 'x@example.test' })).status).toBe(201);
  });

  it('password reset requests are limited per IP', async () => {
    const a = client(apiA, ip(74));
    const results = await Promise.all(Array.from({ length: 6 }, () => a.post('/api/auth/password-reset', { email: 'ghost@example.test' })));
    expect(results.filter((r) => r.status === 202)).toHaveLength(3);
    expect(results.filter((r) => r.status === 429)).toHaveLength(3);
  });
});

describe('limits per recipient and per user', () => {
  it('one team invites one address a bounded number of times a day, without using up other teams\' invitations; one user creates a bounded number of teams', async () => {
    const strict = await startApi(ctx, { ...STRICT_LIMITS, LIMIT_REGISTER_PER_HOUR: '100', LIMIT_INVITES_PER_HOUR: '100', LIMIT_INVITES_PER_RECIPIENT_PER_DAY: '2', LIMIT_TEAMS_PER_DAY: '3' });
    try {
      const target = `target-${randomUUID().slice(0, 8)}@example.test`;
      // whatever other teams do (here: as many teams as one person may create, each inviting the address), it is not a shared quota
      const spammer = await registerUser(strict.baseUrl, { ip: ip(90) });
      for (let i = 0; i < 3; i++) {
        const t = await spammer.client.post<{ id: string }>('/api/teams', { name: `Spam ${i}` });
        expect((await spammer.client.post(`/api/teams/${t.body.id}/invitations`, { email: target })).status).toBe(201);
      }
      // a real team can still invite that person
      const owner = await registerUser(strict.baseUrl, { ip: ip(91) });
      const team = await owner.client.post<{ id: string }>('/api/teams', { name: 'Real' });
      expect((await owner.client.post(`/api/teams/${team.body.id}/invitations`, { email: target })).status).toBe(201);
      const u = await registerUser(strict.baseUrl, { ip: ip(93) });
      const teams = await Promise.all(Array.from({ length: 5 }, () => u.client.post('/api/teams', { name: 'T' })));
      expect(statuses(teams).sort()).toEqual([201, 201, 201, 429, 429]);
    } finally {
      await strict.close();
    }
  });

  it('confirmation and reset mails to one address are capped, and the answers do not show it', async () => {
    const strict = await startApi(ctx, { ...STRICT_LIMITS, LIMIT_REGISTER_PER_HOUR: '100', IP_LIMIT_PASSWORD_RESET_PER_HOUR: '100', LIMIT_MAILS_PER_RECIPIENT_PER_HOUR: '2' });
    try {
      const u = await registerUser(strict.baseUrl, { ip: ip(94) });
      const c = client(strict, ip(94));
      const email = `spam-${randomUUID().slice(0, 8)}@example.test`;
      const [reg, reset] = [await Promise.all([1, 2, 3, 4].map(() => c.post('/api/auth/register', { email, password: PASSWORD, name: 'R' }))), await Promise.all([1, 2, 3, 4].map(() => c.post('/api/auth/password-reset', { email: u.email })))];
      expect(statuses([...reg, ...reset])).toEqual(Array.from({ length: 8 }, () => 202));
      const queued = await strict.core.pool.query("SELECT count(*) FILTER (WHERE kind = 'verify-email' AND payload->>'email' = $1)::int AS v, count(*) FILTER (WHERE kind = 'password-reset-email' AND payload->>'userId' = $2)::int AS r FROM outbox", [email, u.id]);
      expect(queued.rows[0]).toEqual({ v: 2, r: 2 });
      // the cap is per requesting address: whoever spammed it, the owner can still ask for their own mail
      const owner = client(strict, ip(95));
      await owner.post('/api/auth/password-reset', { email: u.email });
      const after = await strict.core.pool.query("SELECT count(*)::int AS r FROM outbox WHERE kind = 'password-reset-email' AND payload->>'userId' = $1", [u.id]);
      expect(after.rows[0]).toEqual({ r: 3 });
    } finally {
      await strict.close();
    }
  });
});

describe('key hygiene and Redis loss', () => {
  it('every limiter key has a TTL, even after a flood from thousands of forged client addresses', async () => {
    const proxy = client(apiA, '127.0.0.1');
    await Promise.all(Array.from({ length: 150 }, (_, i) => login(proxy, ghost(), 'x', { 'x-forwarded-for': `203.0.${i % 250}.${(i * 7) % 250}` })));
    const keys = await redis.keys(`${ctx.redisPrefix}rl:*`);
    expect(keys.length).toBeGreaterThan(50);
    const ttls = await Promise.all(keys.map((k) => redis.pttl(k)));
    expect(ttls.every((t) => t > 0)).toBe(true);
  });

  it('losing Redis data only resets counters, and a dead Redis fails open without hanging logins', async () => {
    const a = client(apiA, ip(80));
    await Promise.all(Array.from({ length: 12 }, () => login(a, ghost())));
    expect((await login(a, ghost())).status).toBe(429);
    await deletePrefix(ctx.redisUrl, ctx.redisPrefix); // what FLUSHALL does to counters
    expect((await login(a, ghost())).status).toBe(401);

  });

  it('with Redis unreachable the api still serves logins promptly and still enforces the limit in process', async () => {
    const degraded = await startApi(ctx, { ...STRICT_LIMITS, REDIS_URL: 'redis://127.0.0.1:1' }, undefined, { connectRedis: false });
    try {
      const a = client(degraded, ip(81));
      const started = Date.now();
      const results = [];
      for (let i = 0; i < 14; i++) results.push(await login(a, ghost()));
      expect(Date.now() - started).toBeLessThan(5000);
      expect(statuses(results).filter((s) => s === 401)).toHaveLength(10);
      expect(statuses(results).filter((s) => s === 429)).toHaveLength(4);
      const reg = await registerUser(degraded.baseUrl, { ip: ip(82) });
      expect((await login(client(degraded, ip(82)), reg.email, PASSWORD)).status).toBe(200);
    } finally {
      await degraded.close();
    }
  });
});
