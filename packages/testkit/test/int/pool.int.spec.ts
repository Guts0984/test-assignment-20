import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { Redis } from 'ioredis';
import { loadTestkitEnv } from '../../src/env';
import { assertTestDatabase } from '../../src/guard';
import { dropStaleDatabases, listTestDatabases, newRunId, runStartMs, workerDatabaseName, cloneDatabase, dropDatabase, urlForDatabase } from '../../src/pool';
import { countKeysWithPrefix, deletePrefix } from '../../src/redis-namespace';
import { createWorkerContext, type WorkerContext } from '../../src/worker-context';

const env = loadTestkitEnv();
let ctx: WorkerContext;

beforeAll(async () => {
  ctx = await createWorkerContext();
});

afterAll(async () => {
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

describe('per-worker database', () => {
  it('is a clone with a safe name and is writable in isolation', async () => {
    assertTestDatabase(ctx.databaseUrl);
    const a = new pg.Client({ connectionString: ctx.databaseUrl });
    await a.connect();
    await a.query('CREATE TABLE probe (id int)');
    await a.query('INSERT INTO probe VALUES (1)');
    await a.end();

    const other = await cloneDatabase(env.TEST_DATABASE_ADMIN_URL, workerDatabaseName(ctx.runId, `${ctx.worker}x`));
    const b = new pg.Client({ connectionString: other });
    await b.connect();
    const exists = await b.query(`SELECT to_regclass('probe') AS t`);
    await b.end();
    await dropDatabase(env.TEST_DATABASE_ADMIN_URL, `${workerDatabaseName(ctx.runId, `${ctx.worker}x`)}`);
    expect(exists.rows[0]?.t).toBeNull(); // clones come from the template, not from a sibling
  });

  it('refuses to clone into a name outside the test prefix', async () => {
    await expect(cloneDatabase(env.TEST_DATABASE_ADMIN_URL, 'app')).rejects.toThrow(/Refusing/);
    await expect(dropDatabase(env.TEST_DATABASE_ADMIN_URL, 'postgres')).rejects.toThrow(/Refusing/);
  });

  it('drops only runs older than one hour as stale', async () => {
    const old = workerDatabaseName(newRunId(Date.now() - 2 * 3600_000, 'aaaa'), 'w1');
    const fresh = workerDatabaseName(newRunId(Date.now() - 60_000, 'bbbb'), 'w1');
    await cloneDatabase(env.TEST_DATABASE_ADMIN_URL, old);
    await cloneDatabase(env.TEST_DATABASE_ADMIN_URL, fresh);
    const dropped = await dropStaleDatabases(env.TEST_DATABASE_ADMIN_URL, Date.now());
    const remaining = await listTestDatabases(env.TEST_DATABASE_ADMIN_URL);
    await dropDatabase(env.TEST_DATABASE_ADMIN_URL, fresh);
    expect(dropped).toContain(old);
    expect(remaining).not.toContain(old);
    expect(remaining).toContain(fresh);
    expect(remaining).toContain(ctx.databaseUrl.split('/').pop());
  });

  it('derives the start time from a run id', () => {
    const id = newRunId(1_800_000_000_000, 'zz99');
    expect(runStartMs(workerDatabaseName(id, 'w3'))).toBe(1_800_000_000_000);
    expect(runStartMs('app_test_template')).toBeUndefined();
    expect(urlForDatabase(env.TEST_DATABASE_ADMIN_URL, 'x')).toContain('/x');
  });
});

describe('redis namespace', () => {
  it('deletes only keys under its own prefix', async () => {
    const redis = new Redis(ctx.redisUrl);
    const sibling = `test:${ctx.runId}:other:k`;
    await redis.set(`${ctx.redisPrefix}a`, '1');
    await redis.set(`${ctx.redisPrefix}b`, '2');
    await redis.set(sibling, '3');
    expect(await countKeysWithPrefix(ctx.redisUrl, ctx.redisPrefix)).toBe(2);
    expect(await deletePrefix(ctx.redisUrl, ctx.redisPrefix)).toBe(2);
    expect(await redis.get(sibling)).toBe('3');
    await redis.del(sibling);
    redis.disconnect();
  });

  it('refuses a non-test prefix', async () => {
    await expect(deletePrefix(ctx.redisUrl, 'app:')).rejects.toThrow(/Refusing/);
  });
});
