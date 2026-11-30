import { Redis } from 'ioredis';
import { assertTestRedisPrefix } from './guard';

export const redisPrefixFor = (runId: string, worker: string): string => `test:${runId}:${worker}:`;

/** Deletes every key under `prefix` (SCAN + UNLINK). Never FLUSHALL: the instance is shared. */
export const deletePrefix = async (redisUrl: string, prefix: string): Promise<number> => {
  assertTestRedisPrefix(prefix);
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  try {
    let cursor = '0';
    let deleted = 0;
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) deleted += await redis.unlink(...keys);
    } while (cursor !== '0');
    return deleted;
  } finally {
    redis.disconnect();
  }
};

export const countKeysWithPrefix = async (redisUrl: string, prefix: string): Promise<number> => {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 2 });
  try {
    let cursor = '0';
    let count = 0;
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 500);
      cursor = next;
      count += keys.length;
    } while (cursor !== '0');
    return count;
  } finally {
    redis.disconnect();
  }
};
