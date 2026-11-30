import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'infra', 'db', 'prisma', 'migrations');

/**
 * Applies the committed migration files of `infra/db` in order. Tests use it to build the template
 * database; compose uses `prisma migrate deploy` instead, and CI runs both paths.
 */
export const applyMigrations = async (databaseUrl: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const dirs = readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    for (const d of dirs) await client.query(readFileSync(join(migrationsDir, d, 'migration.sql'), 'utf8'));
  } finally {
    await client.end();
  }
};
