import { Redis } from 'ioredis';
import pg from 'pg';
import type { ApiEnv } from '../config/env.schema';

/** Connections are lazy: building the app (for OpenAPI export, for example) never needs a database. */
export const createPgPool = (env: Pick<ApiEnv, 'DATABASE_URL' | 'PG_POOL_MAX'>): pg.Pool => new pg.Pool({ connectionString: env.DATABASE_URL, max: env.PG_POOL_MAX });

/**
 * Commands fail fast while Redis is unreachable (no offline queue), so the limiter can fall back
 * immediately instead of piling requests up behind a dead connection.
 */
export const createRedisClient = (env: Pick<ApiEnv, 'REDIS_URL'>): Redis => {
  const redis = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 100, 2000),
  });
  redis.on('error', () => undefined); // outages are handled by callers; an unhandled 'error' event must not crash the process
  return redis;
};
