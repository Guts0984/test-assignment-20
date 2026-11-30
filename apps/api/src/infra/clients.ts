import { Redis } from 'ioredis';
import type pg from 'pg';
import { createPool } from '@docs/db/pool';
import type { ApiEnv } from '../config/env.schema';

/** Connections are lazy: building the app (for OpenAPI export, for example) never needs a database. */
export const createPgPool = (env: Pick<ApiEnv, 'DATABASE_URL' | 'PG_POOL_MAX' | 'PG_IDLE_TX_TIMEOUT_MS'>): pg.Pool =>
  createPool({ connectionString: env.DATABASE_URL, max: env.PG_POOL_MAX, idleTxTimeoutMs: env.PG_IDLE_TX_TIMEOUT_MS });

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
