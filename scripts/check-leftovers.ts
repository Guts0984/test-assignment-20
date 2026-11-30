import { execFileSync } from 'node:child_process';
import { loadRootEnv } from './load-env';
import { loadTestkitEnv } from '../packages/testkit/src/env';
import { listTestDatabases } from '../packages/testkit/src/pool';
import { countKeysWithPrefix } from '../packages/testkit/src/redis-namespace';

loadRootEnv();

/** Fails if a test run left anything behind (CLAUDE.md: self-cleaning pool). */
const main = async (): Promise<void> => {
  const env = loadTestkitEnv();
  const problems: string[] = [];

  const dbs = await listTestDatabases(env.TEST_DATABASE_ADMIN_URL);
  if (dbs.length > 0) problems.push(`databases left: ${dbs.join(', ')}`);

  const keys = await countKeysWithPrefix(env.REDIS_URL, 'test:');
  if (keys > 0) problems.push(`${keys} redis key(s) under "test:"`);

  try {
    const projects = execFileSync('docker', ['compose', 'ls', '--all', '--format', 'json'], { encoding: 'utf8' });
    const names = (JSON.parse(projects || '[]') as { Name: string }[]).map((p) => p.Name);
    const left = names.filter((n) => n === 'docs-e2e' || n === 'docs-stress');
    if (left.length > 0) problems.push(`compose projects left: ${left.join(', ')}`);
  } catch {
    // docker is absent on runners that only run unit/int tests (macOS): nothing to check there
  }

  if (problems.length > 0) {
    console.error(`Leftovers after test run:\n - ${problems.join('\n - ')}`);
    process.exit(1);
  }
  console.log('No test leftovers.');
};

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
