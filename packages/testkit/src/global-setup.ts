import { randomBytes } from 'node:crypto';
import { loadTestkitEnv } from './env';
import { TEMPLATE_DB, createTemplate, dropDatabase, dropRunDatabases, dropStaleDatabases, newRunId } from './pool';
import { deletePrefix } from './redis-namespace';

/**
 * Runs once per Vitest invocation: clears crashed leftovers, builds the migrated template
 * database, and (in the returned teardown) drops everything this run created.
 * `migrate` is a no-op until the db block adds the Prisma schema.
 */
export default async function setup(project: { provide: (key: string, value: string) => void }) {
  const env = loadTestkitEnv();
  const runId = env.TEST_RUN_ID ?? newRunId(Date.now(), randomBytes(2).toString('hex'));

  await dropStaleDatabases(env.TEST_DATABASE_ADMIN_URL, Date.now());
  await createTemplate(env.TEST_DATABASE_ADMIN_URL, async () => undefined);

  project.provide('testRunId', runId);

  return async () => {
    await dropRunDatabases(env.TEST_DATABASE_ADMIN_URL, runId);
    await dropDatabase(env.TEST_DATABASE_ADMIN_URL, TEMPLATE_DB);
    await deletePrefix(env.REDIS_URL, `test:${runId}:`);
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    testRunId: string;
  }
}
