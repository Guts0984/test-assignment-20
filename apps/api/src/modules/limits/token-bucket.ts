import type { Clock } from '../../common/clock';

export type Rule = {
  /** Burst size: how many units can be spent at once. */
  readonly capacity: number;
  /** Units regained per second. */
  readonly refillPerSec: number;
};

export type Decision = { readonly allowed: boolean; readonly retryAfterMs: number };

/** `capacity` units per `windowSec`, refilled smoothly. */
export const perWindow = (capacity: number, windowSec: number): Rule => ({ capacity, refillPerSec: capacity / windowSec });

/**
 * Atomic token bucket. Time comes from Redis, so every api copy agrees; the whole
 * read-refill-spend sequence is one script, so parallel requests cannot overspend.
 * The key expires once the bucket would be full again, which bounds key growth.
 */
export const TOKEN_BUCKET_LUA = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local data = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil then tokens = capacity; ts = now end
tokens = math.min(capacity, tokens + math.max(0, now - ts) * rate)
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'ts', tostring(now))
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate) + 1000)
return { allowed, retry }
`;

/** Counts an attempt only while the limit has room: check and count are one step. */
export const RESERVE_ATTEMPT_LUA = `
local c = tonumber(redis.call('GET', KEYS[1]) or '0')
if c >= tonumber(ARGV[1]) then return { 0, redis.call('PTTL', KEYS[1]) } end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return { 1, 0 }
`;

export const RELEASE_ATTEMPT_LUA = `
if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then return redis.call('DECR', KEYS[1]) end
return 0
`;

type Bucket = { tokens: number; at: number; expiresAt: number };

/** The same algorithm in process memory: the documented fallback when Redis is unavailable. */
export const createLocalBucket = (clock: Clock, maxKeys = 50_000) => {
  const buckets = new Map<string, Bucket>();
  const counters = new Map<string, { count: number; expiresAt: number }>();

  const sweep = (now: number): void => {
    if (buckets.size + counters.size < maxKeys) return;
    for (const [k, b] of buckets) if (b.expiresAt < now) buckets.delete(k);
    for (const [k, c] of counters) if (c.expiresAt < now) counters.delete(k);
    while (buckets.size + counters.size >= maxKeys) {
      const first = buckets.keys().next().value ?? counters.keys().next().value;
      if (first === undefined) break;
      buckets.delete(first);
      counters.delete(first);
    }
  };

  const consume = (key: string, rule: Rule, cost = 1): Decision => {
    const now = clock.now().getTime();
    sweep(now);
    const rate = rule.refillPerSec / 1000;
    const b = buckets.get(key) ?? { tokens: rule.capacity, at: now, expiresAt: 0 };
    const tokens = Math.min(rule.capacity, b.tokens + Math.max(0, now - b.at) * rate);
    const allowed = tokens >= cost;
    buckets.set(key, { tokens: allowed ? tokens - cost : tokens, at: now, expiresAt: now + Math.ceil(rule.capacity / rate) + 1000 });
    return { allowed, retryAfterMs: allowed ? 0 : Math.ceil((cost - tokens) / rate) };
  };

  const reserve = (key: string, limit: number, windowMs: number): Decision => {
    const now = clock.now().getTime();
    sweep(now);
    const c = counters.get(key);
    const live = c && c.expiresAt > now ? c : { count: 0, expiresAt: now + windowMs };
    if (live.count >= limit) return { allowed: false, retryAfterMs: live.expiresAt - now };
    counters.set(key, { count: live.count + 1, expiresAt: live.expiresAt });
    return { allowed: true, retryAfterMs: 0 };
  };

  const release = (key: string): void => {
    const c = counters.get(key);
    if (c && c.count > 0) counters.set(key, { ...c, count: c.count - 1 });
  };

  return { consume, reserve, release, clear: (key: string): void => void counters.delete(key), size: (): number => buckets.size + counters.size };
};

export type LocalBucket = ReturnType<typeof createLocalBucket>;
