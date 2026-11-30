import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { createTrustedProxies, type TrustedProxies } from '../common/client-ip';
import { createOffsetClock, systemClock, type Clock, type OffsetClock } from '../common/clock';
import type { ApiEnv } from '../config/env.schema';
import { createPgPool, createRedisClient } from '../infra/clients';
import { createLimiter, type Limiter } from '../modules/limits/limiter';
import { createLocalBucket } from '../modules/limits/token-bucket';

/** Everything the feature modules share. Built once per process (or per test app). */
export type Core = {
  readonly env: ApiEnv;
  readonly pool: Pool;
  readonly redis: Redis;
  readonly clock: Clock;
  /** Present only when CLOCK_MODE=controlled, so tests can move time on every copy. */
  readonly offsetClock: OffsetClock | undefined;
  readonly limiter: Limiter;
  readonly proxies: TrustedProxies;
};

export const createCore = (env: ApiEnv): Core => {
  const pool = createPgPool(env);
  const redis = createRedisClient(env);
  const offsetClock = env.CLOCK_MODE === 'controlled' ? createOffsetClock() : undefined;
  const clock = offsetClock ?? systemClock;
  const limiter = createLimiter({
    redis,
    local: createLocalBucket(clock),
    keyPrefix: env.REDIS_KEY_PREFIX,
    opTimeoutMs: env.REDIS_OP_TIMEOUT_MS,
  });
  return { env, pool, redis, clock, offsetClock, limiter, proxies: createTrustedProxies(env.TRUSTED_PROXY_CIDRS) };
};

export const closeCore = async (core: Core): Promise<void> => {
  core.redis.disconnect();
  await core.pool.end();
};
