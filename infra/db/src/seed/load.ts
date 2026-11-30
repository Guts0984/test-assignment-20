import type { Pool } from 'pg';
import { withTransaction, type Queryable } from '../queryable';
import { TABLE_ORDER, type Row, type SeedPlan } from './types';

const toParam = (v: unknown): unknown => {
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (v !== null && typeof v === 'object' && !(v instanceof Date)) return JSON.stringify(v);
  return v;
};

const insertRows = async (q: Queryable, table: string, rows: readonly Row[]): Promise<void> => {
  const first = rows[0];
  if (!first) return;
  const cols = Object.keys(first);
  const perChunk = Math.max(1, Math.floor(30_000 / cols.length));
  for (let i = 0; i < rows.length; i += perChunk) {
    const chunk = rows.slice(i, i + perChunk);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => {
      const placeholders = cols.map((c) => {
        values.push(toParam(row[c]));
        return '$' + String(values.length);
      });
      return '(' + placeholders.join(', ') + ')';
    });
    await q.query('INSERT INTO ' + table + ' (' + cols.join(', ') + ') VALUES ' + tuples.join(', '), values);
  }
};

export type LoadResult = { readonly seeded: boolean };

/**
 * Loads the plan in one transaction, and only into an empty database. A transaction-level advisory
 * lock makes concurrent starters (several containers) safe: the second one finds data and stops.
 */
export const loadSeedIfEmpty = async (pool: Pool, plan: SeedPlan): Promise<LoadResult> =>
  withTransaction(pool, async (q) => {
    await q.query("SELECT pg_advisory_xact_lock(hashtextextended('seed', 0))");
    const existing = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM users');
    if ((existing.rows[0]?.n ?? 0) > 0) return { seeded: false };
    for (const table of TABLE_ORDER) await insertRows(q, table, plan[table]);
    return { seeded: true };
  });
