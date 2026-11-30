import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { systemClock } from '../../src/common/clock';
import { createLimiter, type Limiter } from '../../src/modules/limits/limiter';
import { createLocalBucket, perWindow } from '../../src/modules/limits/token-bucket';

let ctx: WorkerContext;
let redis: Redis;

const make = (r: Redis = redis, onFallback?: (reason: string) => void): Limiter =>
  createLimiter({ redis: r, local: createLocalBucket(systemClock), keyPrefix: ctx.redisPrefix, opTimeoutMs: 200, ...(onFallback ? { onFallback } : {}) });

beforeAll(async () => {
  ctx = await createWorkerContext();
  redis = new Redis(ctx.redisUrl);
});

afterAll(async () => {
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
  redis.disconnect();
});

describe('redis limiter', () => {
  it('100 parallel requests against a limit of 10 allow exactly 10 (atomic, no check-then-set race)', async () => {
    const limiter = make();
    const key = randomUUID();
    const rule = { capacity: 10, refillPerSec: 0.0001 };
    const results = await Promise.all(Array.from({ length: 100 }, () => limiter.consume(key, rule)));
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.find((r) => !r.allowed)?.retryAfterMs).toBeGreaterThan(0);
  });

  it('two api copies (two limiters, one Redis) share a single budget', async () => {
    const a = make();
    const b = make(new Redis(ctx.redisUrl));
    const key = randomUUID();
    const rule = { capacity: 20, refillPerSec: 0.0001 };
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? a : b).consume(key, rule)));
    expect(results.filter((r) => r.allowed)).toHaveLength(20);
  });

  it('an attacker key is denied while other keys keep passing', async () => {
    const limiter = make();
    const rule = { capacity: 3, refillPerSec: 0.0001 };
    const attacker = `ip:${randomUUID()}`;
    for (let i = 0; i < 50; i++) await limiter.consume(attacker, rule);
    expect((await limiter.consume(attacker, rule)).allowed).toBe(false);
    expect((await limiter.consume(`ip:${randomUUID()}`, rule)).allowed).toBe(true);
  });

  it('refills: after waiting the advertised retry time the next request passes', async () => {
    const limiter = make();
    const key = randomUUID();
    const rule = perWindow(2, 1); // 2 per second
    await limiter.consume(key, rule);
    await limiter.consume(key, rule);
    const denied = await limiter.consume(key, rule);
    expect(denied.allowed).toBe(false);
    await new Promise((r) => setTimeout(r, denied.retryAfterMs + 20)); // real Redis time: the only place a wait is unavoidable
    expect((await limiter.consume(key, rule)).allowed).toBe(true);
  });

  it('every key expires (no unbounded key growth) and the TTL is close to the refill time', async () => {
    const limiter = make();
    const key = randomUUID();
    await limiter.consume(key, perWindow(60, 60));
    const ttl = await redis.pttl(`${ctx.redisPrefix}rl:${key}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(62_000);
    await limiter.failures.reserve(`f:${key}`, 5, 5000);
    expect(await redis.pttl(`${ctx.redisPrefix}rl:f:${key}`)).toBeGreaterThan(0);
  });

  it('failure counters are atomic under parallel failures and clearable', async () => {
    const limiter = make();
    const key = `login:${randomUUID()}`;
    const tries = await Promise.all(Array.from({ length: 25 }, () => limiter.failures.reserve(key, 5, 60_000)));
    expect(tries.filter((t) => t.allowed)).toHaveLength(5);
    expect(tries.find((t) => !t.allowed)?.retryAfterMs).toBeGreaterThan(0);
    await limiter.failures.release(key);
    expect((await limiter.failures.reserve(key, 5, 60_000)).allowed).toBe(true);
    expect((await limiter.failures.reserve(key, 5, 60_000)).allowed).toBe(false);
    await limiter.failures.clear(key);
    expect((await limiter.failures.reserve(key, 5, 60_000)).allowed).toBe(true);
  });

  it('survives losing Redis data (FLUSHALL-style): counters just reset', async () => {
    const limiter = make();
    const key = randomUUID();
    const rule = { capacity: 2, refillPerSec: 0.0001 };
    await limiter.consume(key, rule);
    await limiter.consume(key, rule);
    expect((await limiter.consume(key, rule)).allowed).toBe(false);
    await redis.del(`${ctx.redisPrefix}rl:${key}`);
    expect((await limiter.consume(key, rule)).allowed).toBe(true);
  });
});

describe('redis unavailable', () => {
  const dead = (): Redis => new Redis('redis://127.0.0.1:1', { lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0, retryStrategy: () => null });

  it('fails open to the in-process limiter, never hangs, and still enforces the limit locally', async () => {
    const reasons: string[] = [];
    const limiter = make(dead(), (r) => reasons.push(r));
    const rule = { capacity: 3, refillPerSec: 0.0001 };
    const started = Date.now();
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await limiter.consume('k', rule));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false, false]);
    expect(reasons.length).toBeGreaterThan(0);
  });

  it('failure counters fall back too, so login lockout still works without Redis', async () => {
    const limiter = make(dead());
    const tries = await Promise.all([1, 2, 3].map(() => limiter.failures.reserve('acct', 2, 10_000)));
    expect(tries.map((t) => t.allowed)).toEqual([true, true, false]);
    await limiter.failures.clear('acct');
    expect((await limiter.failures.reserve('acct', 2, 10_000)).allowed).toBe(true);
  });

  it('a slow Redis is cut off by the operation timeout', async () => {
    const slow = new Redis(ctx.redisUrl);
    const limiter = createLimiter({ redis: slow, local: createLocalBucket(systemClock), keyPrefix: ctx.redisPrefix, opTimeoutMs: 1 });
    const started = Date.now();
    for (let i = 0; i < 20; i++) await limiter.consume(randomUUID(), { capacity: 1, refillPerSec: 1 });
    expect(Date.now() - started).toBeLessThan(2000);
    slow.disconnect();
  });
});
