import { hash } from '@node-rs/argon2';
import pg from 'pg';
import { loadDbEnv } from '../config/env';
import { loadSeedIfEmpty } from './load';
import { buildSeedPlan } from './plan';

/** Seeds the database with demo data when it is empty. Invoked by the compose `migrate` service. */
const main = async (): Promise<void> => {
  const env = loadDbEnv();
  if (env.SEED_SIZE === 'none') {
    process.stdout.write('Seed skipped (SEED_SIZE=none)\n');
    return;
  }
  // argon2id is the library default
  const passwordHash = await hash(env.SEED_PASSWORD, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
  try {
    const { seeded } = await loadSeedIfEmpty(pool, buildSeedPlan(env.SEED_SIZE, passwordHash));
    process.stdout.write(seeded ? `Seeded ${env.SEED_SIZE} data set\n` : 'Database is not empty: seed skipped\n');
  } finally {
    await pool.end();
  }
};

main().catch((e: unknown) => {
  process.stderr.write(`Seed failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
