import { inject } from 'vitest';
import { loadTestkitEnv } from './env';
import { cloneDatabase, workerDatabaseName } from './pool';
import { redisPrefixFor } from './redis-namespace';

declare module 'vitest' {
  export interface ProvidedContext {
    testRunId: string;
  }
}

export type WorkerContext = {
  readonly runId: string;
  readonly worker: string;
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly redisPrefix: string;
  readonly stressIterations: number;
};

/** Gives the calling Vitest worker its own database clone and Redis namespace. */
export const createWorkerContext = async (): Promise<WorkerContext> => {
  const env = loadTestkitEnv();
  const runId = inject('testRunId');
  const worker = `w${process.env.VITEST_POOL_ID ?? '0'}`;
  const databaseUrl = await cloneDatabase(env.TEST_DATABASE_ADMIN_URL, workerDatabaseName(runId, worker));
  return {
    runId,
    worker,
    databaseUrl,
    redisUrl: env.REDIS_URL,
    redisPrefix: redisPrefixFor(runId, worker),
    stressIterations: env.STRESS_ITERATIONS,
  };
};
