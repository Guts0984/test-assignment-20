import pg from 'pg';
import { TEST_DB_PREFIX, assertTestDatabase } from './guard';

export const TEMPLATE_DB = `${TEST_DB_PREFIX}template`;
const ONE_HOUR_MS = 60 * 60 * 1000;

const withAdmin = async <T>(adminUrl: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
};

const quote = (ident: string): string => `"${ident.replace(/"/g, '""')}"`;

export const urlForDatabase = (adminUrl: string, database: string): string => {
  const u = new URL(adminUrl);
  u.pathname = `/${database}`;
  return u.toString();
};

export const workerDatabaseName = (runId: string, worker: string): string => `${TEST_DB_PREFIX}${runId}_${worker}`;

/** Creates a fresh template database and applies `migrate` to it once per run. */
export const createTemplate = async (
  adminUrl: string,
  migrate: (templateUrl: string) => Promise<void>,
): Promise<void> => {
  await withAdmin(adminUrl, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${quote(TEMPLATE_DB)} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${quote(TEMPLATE_DB)}`);
  });
  const url = urlForDatabase(adminUrl, TEMPLATE_DB);
  assertTestDatabase(url);
  await migrate(url);
};

export const cloneDatabase = async (adminUrl: string, name: string): Promise<string> => {
  assertTestDatabase(urlForDatabase(adminUrl, name));
  await withAdmin(adminUrl, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${quote(name)} TEMPLATE ${quote(TEMPLATE_DB)}`);
  });
  return urlForDatabase(adminUrl, name);
};

export const dropDatabase = async (adminUrl: string, name: string): Promise<void> => {
  assertTestDatabase(urlForDatabase(adminUrl, name));
  await withAdmin(adminUrl, (c) => c.query(`DROP DATABASE IF EXISTS ${quote(name)} WITH (FORCE)`));
};

export const listTestDatabases = (adminUrl: string): Promise<readonly string[]> =>
  withAdmin(adminUrl, async (c) => {
    const r = await c.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE $1 ORDER BY 1`, [
      `${TEST_DB_PREFIX}%`,
    ]);
    return r.rows.map((row) => row.datname);
  });

/** Drops databases of this run, and any leftover older than one hour from crashed runs. */
export const dropRunDatabases = async (adminUrl: string, runId: string): Promise<void> => {
  const names = await listTestDatabases(adminUrl);
  const mine = names.filter((n) => n.startsWith(`${TEST_DB_PREFIX}${runId}_`));
  await Promise.all(mine.map((n) => dropDatabase(adminUrl, n)));
};

export const dropStaleDatabases = async (adminUrl: string, nowMs: number): Promise<readonly string[]> => {
  const dropped: string[] = [];
  const names = await withAdmin(adminUrl, async (c) => {
    // Database creation time is not stored in pg_database; the run id embeds it (see newRunId).
    const r = await c.query<{ datname: string }>(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [
      `${TEST_DB_PREFIX}%`,
    ]);
    return r.rows.map((row) => row.datname);
  });
  for (const name of names) {
    const startedAt = runStartMs(name);
    if (startedAt !== undefined && nowMs - startedAt > ONE_HOUR_MS) {
      await dropDatabase(adminUrl, name);
      dropped.push(name);
    }
  }
  return dropped;
};

/** Run ids are `<base36 start ms><random>` so staleness can be derived from the name alone. */
export const newRunId = (nowMs: number, randomSuffix: string): string => `${nowMs.toString(36)}${randomSuffix}`;

export const runStartMs = (databaseName: string): number | undefined => {
  const m = new RegExp(`^${TEST_DB_PREFIX}([0-9a-z]{8})[0-9a-z]*_`).exec(databaseName);
  const stamp = m?.[1];
  if (stamp === undefined) return undefined;
  const ms = Number.parseInt(stamp, 36);
  return Number.isFinite(ms) ? ms : undefined;
};
