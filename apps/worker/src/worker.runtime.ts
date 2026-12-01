import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { createPool } from '@docs/db/pool';
import { fromPg } from '@docs/db/queryable';
import { startNotifyListener, type CommitListener } from '@docs/db/notify-listener';
import { createOffsetClock, systemClock, type Clock } from '@docs/shared/clock/clock';
import type { WorkerEnv } from './config/env.schema';
import { createMailer } from './infra/mail';
import { createStorage } from './infra/storage';
import { ensureTrashPurgeScheduled } from './jobs/trash-purge/trash-purge.job';
import { createRegistry } from './jobs/registry';
import type { Deps } from './jobs/types';
import { claimDue, executeJob, type OutboxConfig } from './reconciler/reconciler';

export type WorkerRuntime = { readonly deps: Deps; readonly start: () => Promise<void>; readonly stop: () => Promise<void> };

const QUEUE = 'jobs';

export const buildDeps = (env: WorkerEnv, pool: pg.Pool, clock: Clock): Deps => ({
  pool,
  q: fromPg(pool),
  clock,
  mail: createMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, from: env.MAIL_FROM }),
  storage: createStorage({ endpoint: env.S3_ENDPOINT, region: env.S3_REGION, bucket: env.S3_BUCKET, accessKey: env.S3_ACCESS_KEY, secretKey: env.S3_SECRET_KEY }),
  config: {
    versionActiveMs: env.VERSION_ACTIVE_MS, versionIdleMs: env.VERSION_IDLE_MS, digestWindowMs: env.DIGEST_WINDOW_MS, digestsPerRecipientPerHour: env.LIMIT_MAILS_PER_RECIPIENT_PER_HOUR,
    trashRetentionDays: env.TRASH_RETENTION_DAYS, trashPurgeEveryMs: env.TRASH_PURGE_EVERY_MS, publicAppUrl: env.PUBLIC_APP_URL,
    pdf: { timeoutMs: env.PDF_TIMEOUT_MS, noSandbox: env.PDF_NO_SANDBOX, chromiumPath: env.CHROMIUM_PATH },
  },
});

/**
 * The background side. The outbox in Postgres is the source of truth for what must run; BullMQ only spreads
 * the work over processes. The reconciler enqueues claimed rows with the outbox id as the job id, so a job is
 * never queued twice, and after Redis loses everything the same rows are simply claimed again and re-queued.
 */
export const createWorkerRuntime = (env: WorkerEnv): WorkerRuntime => {
  const pool = createPool({ connectionString: env.DATABASE_URL, max: env.PG_POOL_MAX, idleTxTimeoutMs: env.WORKER_PG_IDLE_TX_TIMEOUT_MS });
  const offset = env.CLOCK_MODE === 'controlled' ? createOffsetClock() : undefined;
  const deps = buildDeps(env, pool, offset ?? systemClock);
  const registry = createRegistry(deps);
  const outbox: OutboxConfig = { batch: env.OUTBOX_BATCH, visibilityMs: env.OUTBOX_VISIBILITY_MS, maxAttempts: env.OUTBOX_MAX_ATTEMPTS };

  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  redis.on('error', () => undefined);
  const queue = new Queue(QUEUE, { connection: redis, prefix: env.BULLMQ_PREFIX });
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  let ticking: Promise<void> | undefined;
  let listener: CommitListener | undefined;

  const runTick = async (): Promise<void> => {
    try {
      for (const job of await claimDue(deps, outbox)) {
        await queue
          .add(job.kind, { outboxId: job.id, kind: job.kind, payload: job.payload, attempts: job.attempts }, { jobId: `outbox-${job.id}`, removeOnComplete: true, removeOnFail: true })
          .catch(() => undefined); // Redis is away: the claim lapses and the row is claimed and queued again
      }
    } catch {
      // the database is away: try again on the next tick
    } finally {
      ticking = undefined;
    }
  };
  const tick = (): void => {
    ticking ??= runTick();
  };

  return {
    deps,
    start: async () => {
      void deps.storage.ensureBucket().catch(() => undefined); // object storage may come up later; the export job checks again
      await ensureTrashPurgeScheduled(deps);
      listener = startNotifyListener({ connectionString: env.DATABASE_URL, handlers: offset ? { test_clock: (v) => offset.set(Number(v)) } : {} });
      worker = new Worker(
        QUEUE,
        async (job) => {
          const data = job.data as { outboxId: number; kind: string; payload: unknown; attempts: number };
          await executeJob(deps, registry, outbox, { id: data.outboxId, kind: data.kind, payload: data.payload, attempts: data.attempts });
        },
        { connection: redis.duplicate({ maxRetriesPerRequest: null }), prefix: env.BULLMQ_PREFIX, concurrency: env.WORKER_CONCURRENCY, lockDuration: env.BULLMQ_LOCK_MS, stalledInterval: env.BULLMQ_STALLED_MS, maxStalledCount: 10 },
      );
      worker.on('error', () => undefined);
      timer = setInterval(tick, env.OUTBOX_POLL_MS);
    },
    stop: async () => {
      if (timer) clearInterval(timer);
      await ticking; // an unfinished tick must not find its queue closed under it
      await worker?.close();
      await queue.close();
      await listener?.stop();
      redis.disconnect();
      await pool.end();
    },
  };
};
