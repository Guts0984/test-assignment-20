import type { Redis } from 'ioredis';
import { FAILURE_COUNTER_LUA, TOKEN_BUCKET_LUA, type Decision, type LocalBucket, type Rule } from './token-bucket';

export type FailureCounter = {
  readonly count: (key: string) => Promise<{ count: number; ttlMs: number }>;
  readonly record: (key: string, windowMs: number) => Promise<number>;
  readonly clear: (key: string) => Promise<void>;
};

export type Limiter = {
  readonly consume: (key: string, rule: Rule, cost?: number) => Promise<Decision>;
  readonly failures: FailureCounter;
};

export type LimiterDeps = {
  readonly redis: Redis;
  readonly local: LocalBucket;
  readonly keyPrefix: string;
  readonly opTimeoutMs: number;
  readonly onFallback?: (reason: string) => void;
};

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`limiter redis timeout after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });

/**
 * Counters live in Redis so all three api copies share one budget. If Redis is down, slow or was
 * flushed, the limiter FAILS OPEN to the same algorithm in process memory: login and registration
 * never hang, editing is never blocked by a limiter outage, and the effective ceiling is at most
 * (copies x limit) until Redis returns. Losing Redis only resets counters.
 */
export const createLimiter = (d: LimiterDeps): Limiter => {
  const k = (key: string): string => `${d.keyPrefix}rl:${key}`;
  const fallback = <T>(reason: unknown, run: () => T): T => {
    d.onFallback?.(reason instanceof Error ? reason.message : String(reason));
    return run();
  };

  const consume = async (key: string, rule: Rule, cost = 1): Promise<Decision> => {
    try {
      const res = (await withTimeout(
        d.redis.eval(TOKEN_BUCKET_LUA, 1, k(key), String(rule.capacity), String(rule.refillPerSec / 1000), String(cost)),
        d.opTimeoutMs,
      )) as [number, number];
      return { allowed: res[0] === 1, retryAfterMs: res[1] };
    } catch (e) {
      return fallback(e, () => d.local.consume(key, rule, cost));
    }
  };

  const failures: FailureCounter = {
    count: async (key) => {
      try {
        const [count, ttl] = await withTimeout(
          Promise.all([d.redis.get(k(key)), d.redis.pttl(k(key))]),
          d.opTimeoutMs,
        );
        return { count: Number(count ?? 0), ttlMs: Math.max(0, ttl) };
      } catch (e) {
        return fallback(e, () => d.local.count(key));
      }
    },
    record: async (key, windowMs) => {
      try {
        return Number(await withTimeout(d.redis.eval(FAILURE_COUNTER_LUA, 1, k(key), String(windowMs)), d.opTimeoutMs));
      } catch (e) {
        return fallback(e, () => d.local.record(key, windowMs));
      }
    },
    clear: async (key) => {
      d.local.clear(key);
      try {
        await withTimeout(d.redis.del(k(key)), d.opTimeoutMs);
      } catch {
        // nothing to clear in Redis if it is unreachable; the local counter is already gone
      }
    },
  };

  return { consume, failures };
};
