import type { Redis } from 'ioredis';
import { RELEASE_ATTEMPT_LUA, RESERVE_ATTEMPT_LUA, TOKEN_BUCKET_LUA, type Decision, type LocalBucket, type Rule } from './token-bucket';

/** Attempts that count unless they succeed. One is reserved BEFORE the password is checked, so parallel guesses cannot all slip under the limit. */
export type FailureCounter = {
  readonly reserve: (key: string, limit: number, windowMs: number) => Promise<Decision>;
  /** Gives one reservation back (the attempt was never judged). */
  readonly release: (key: string) => Promise<void>;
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

  /** Undoing a count happens in both places: the attempt may have been counted in either. */
  const undo = async (local: () => void, redis: () => Promise<unknown>): Promise<void> => {
    local();
    try {
      await withTimeout(redis(), d.opTimeoutMs);
    } catch {
      // nothing to undo in Redis if it is unreachable; the key expires by itself
    }
  };

  const failures: FailureCounter = {
    reserve: async (key, limit, windowMs) => {
      try {
        const [allowed, ttl] = (await withTimeout(d.redis.eval(RESERVE_ATTEMPT_LUA, 1, k(key), String(limit), String(windowMs)), d.opTimeoutMs)) as [number, number];
        return { allowed: allowed === 1, retryAfterMs: Math.max(0, ttl) };
      } catch (e) {
        return fallback(e, () => d.local.reserve(key, limit, windowMs));
      }
    },
    release: (key) => undo(() => d.local.release(key), () => d.redis.eval(RELEASE_ATTEMPT_LUA, 1, k(key))),
    clear: (key) => undo(() => d.local.clear(key), () => d.redis.del(k(key))),
  };

  return { consume, failures };
};
