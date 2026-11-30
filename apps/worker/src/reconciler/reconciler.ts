import { claimOutbox, markOutboxDone, markOutboxFailure, rescheduleOutbox, type OutboxJob } from '@docs/db/sql/outbox';
import type { Handler, JobInput } from '../jobs/types';
import type { Deps } from '../jobs/types';

export type OutboxConfig = { readonly batch: number; readonly visibilityMs: number; readonly maxAttempts: number };

const backoffMs = (attempts: number): number => Math.min(60_000, 1000 * 2 ** Math.max(0, attempts - 1));

/** Runs one claimed job and records the outcome in the outbox row, the only place the result lives. */
export const executeJob = async (d: Deps, registry: Readonly<Record<string, Handler>>, cfg: Pick<OutboxConfig, 'maxAttempts'>, job: JobInput): Promise<'done' | 'rescheduled' | 'failed' | 'retry'> => {
  try {
    const handler = registry[job.kind];
    if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
    const result = await handler(job);
    if ('done' in result) {
      await markOutboxDone(d.q, job.id);
      return 'done';
    }
    await rescheduleOutbox(d.q, { id: job.id, runAfter: result.reschedule });
    return 'rescheduled';
  } catch (e) {
    const now = d.clock.now();
    const outcome = await markOutboxFailure(d.q, { id: job.id, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e), maxAttempts: cfg.maxAttempts, retryAt: new Date(now.getTime() + backoffMs(job.attempts)) });
    return outcome;
  }
};

/** Claims what is due. The rows stay in Postgres: a lost queue only means they are claimed again after the visibility timeout. */
export const claimDue = (d: Deps, cfg: OutboxConfig): Promise<readonly OutboxJob[]> => claimOutbox(d.q, { now: d.clock.now(), batch: cfg.batch, visibilityMs: cfg.visibilityMs });

/**
 * Claims and executes everything currently due, without any queue. This is what the reconciler's job
 * handlers do per job; tests call it directly to run the system on a manual clock.
 */
export const drainOutbox = async (d: Deps, registry: Readonly<Record<string, Handler>>, cfg: OutboxConfig): Promise<number> => {
  let ran = 0;
  for (let round = 0; round < 20; round++) {
    const jobs = await claimDue(d, cfg);
    if (jobs.length === 0) break;
    for (const j of jobs) {
      await executeJob(d, registry, cfg, j);
      ran++;
    }
  }
  return ran;
};
