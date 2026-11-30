import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { loadTestkitEnv } from '@docs/testkit/env';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { useDb, mkWorld } from '../../../../infra/db/test/helpers';
import { parseWorkerEnv } from '../../src/config/env.schema';
import { claimDue } from '../../src/reconciler/reconciler';
import { createWorkerRuntime, type WorkerRuntime } from '../../src/worker.runtime';
import { OUTBOX } from './helpers';

const db = useDb();
const running: WorkerRuntime[] = [];
const NO_STORAGE = 'http://127.0.0.1:1'; // nothing listens here: these jobs never touch object storage

const startWorker = async (overrides: Record<string, string> = {}): Promise<WorkerRuntime> => {
  const env = loadTestkitEnv();
  const parsed = parseWorkerEnv({
    DATABASE_URL: db.ctx.databaseUrl, REDIS_URL: db.ctx.redisUrl, REDIS_KEY_PREFIX: db.ctx.redisPrefix, BULLMQ_PREFIX: `${db.ctx.redisPrefix}bull`,
    S3_ENDPOINT: NO_STORAGE, S3_ACCESS_KEY: 'test-access-key', S3_SECRET_KEY: 'test-secret-key', SMTP_HOST: env.SMTP_HOST, SMTP_PORT: String(env.SMTP_PORT),
    OUTBOX_POLL_MS: '100', OUTBOX_VISIBILITY_MS: '1500', OUTBOX_MAX_ATTEMPTS: '3', PG_POOL_MAX: '4', NODE_ENV: 'test', ...overrides,
  });
  if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
  const runtime = createWorkerRuntime(parsed.data);
  running.push(runtime);
  await runtime.start();
  return runtime;
};
const stopWorkers = async (): Promise<void> => {
  await Promise.all(running.splice(0).map((r) => r.stop()));
};
afterAll(async () => {
  await stopWorkers();
  await deletePrefix(db.ctx.redisUrl, db.ctx.redisPrefix);
});

const indexed = async (pageId: string) => (await db.q.query('SELECT 1 FROM search_docs WHERE doc_id = $1', [pageId])).rowCount === 1;
const queueIndexJob = async (pageId: string) => {
  const now = new Date();
  await enqueueOutbox(db.q, { kind: 'search-index', dedupeKey: pageId, payload: { docId: pageId }, runAfter: now, now });
};
const states = async () => (await db.q.query<{ state: string; n: number }>("SELECT state, count(*)::int AS n FROM outbox WHERE kind = 'search-index' GROUP BY state")).rows;

describe('the background side over real Redis and BullMQ', () => {
  afterEach(stopWorkers);

  it('two workers share a queue: every job runs, and each outbox row is finished exactly once', async () => {
    const pages: string[] = [];
    for (let i = 0; i < 12; i++) {
      const w = await mkWorld(db.q);
      pages.push(w.pageId);
      await queueIndexJob(w.pageId);
    }
    await startWorker();
    await startWorker();
    await waitFor(async () => (await Promise.all(pages.map(indexed))).every(Boolean), { timeoutMs: 15_000, what: 'all pages indexed' });
    await waitFor(async () => !(await states()).some((s) => s.state !== 'done'), { timeoutMs: 15_000, what: 'every outbox row done' });
    const rows = await db.q.query<{ attempts: number }>("SELECT attempts FROM outbox WHERE kind = 'search-index'");
    expect(rows.rows.every((r) => r.attempts <= 1)).toBe(true);
  }, 40_000);

  it('losing every Redis key loses no job: claimed work whose queue entry vanished is claimed and run again', async () => {
    const w = await mkWorld(db.q);
    await queueIndexJob(w.pageId);

    // a worker claims the row and queues it, then Redis forgets everything before anything runs it
    const redis = new Redis(db.ctx.redisUrl, { maxRetriesPerRequest: null });
    const queue = new Queue('jobs', { connection: redis, prefix: `${db.ctx.redisPrefix}bull` });
    const claimed = await db.q.query<{ id: number }>("UPDATE outbox SET claimed_until = now() + interval '1500 milliseconds' WHERE kind = 'search-index' AND dedupe_key = $1 AND state = 'pending' RETURNING id", [w.pageId]);
    expect(claimed.rowCount).toBe(1);
    await queue.add('search-index', { outboxId: claimed.rows[0]?.id, kind: 'search-index', payload: { docId: w.pageId }, attempts: 0 }, { jobId: `outbox-${claimed.rows[0]?.id}` });
    expect(await deletePrefix(db.ctx.redisUrl, `${db.ctx.redisPrefix}bull`)).toBeGreaterThan(0);
    await queue.close();
    redis.disconnect();
    expect(await indexed(w.pageId)).toBe(false);

    await startWorker();
    await waitFor(() => indexed(w.pageId), { timeoutMs: 15_000, what: 'the lost job to run after its claim lapsed' });
    await waitFor(async () => (await db.q.query("SELECT 1 FROM outbox WHERE dedupe_key = $1 AND state = 'done'", [w.pageId])).rowCount === 1, { timeoutMs: 10_000, what: 'row done' });
  }, 40_000);

  it('Redis wiped while the worker is running: rows still pending are queued again by the next tick', async () => {
    await startWorker();
    const w = await mkWorld(db.q);
    await deletePrefix(db.ctx.redisUrl, db.ctx.redisPrefix);
    await queueIndexJob(w.pageId);
    await waitFor(() => indexed(w.pageId), { timeoutMs: 15_000, what: 'indexing after a Redis wipe' });
  }, 40_000);

  it('a job is not queued while its claim is still valid (no duplicates from a second ticking worker)', async () => {
    const w = await mkWorld(db.q);
    await queueIndexJob(w.pageId);
    const deps = (await startWorker({ OUTBOX_POLL_MS: '3600000' })).deps; // never ticks by itself
    const first = await claimDue(deps, OUTBOX);
    const second = await claimDue(deps, OUTBOX);
    expect(first.some((j) => j.kind === 'search-index')).toBe(true);
    expect(second.filter((j) => (j.payload as { docId?: string }).docId === w.pageId)).toEqual([]);
  });
});
