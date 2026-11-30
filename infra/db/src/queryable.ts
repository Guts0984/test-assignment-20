import type { Pool, PoolClient, QueryResultRow } from 'pg';

/** The slice of a pg client the SQL modules need; satisfied by a pool, a client or a transaction. */
export type Queryable = {
  readonly query: <R extends QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<{ rows: R[]; rowCount: number }>;
};

export const fromPg = (c: Pool | PoolClient): Queryable => ({
  query: async <R extends QueryResultRow>(text: string, values?: readonly unknown[]) => {
    const r = await c.query<R>(text, values === undefined ? undefined : [...values]);
    return { rows: r.rows, rowCount: r.rowCount ?? 0 };
  },
});

export const withTransaction = async <T>(pool: Pool, fn: (q: Queryable) => Promise<T>): Promise<T> => {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(fromPg(client));
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch((cause: unknown) => {
      broken = new Error('the connection was lost', { cause }); // never hand it out again
    });
    throw e;
  } finally {
    client.release(broken);
  }
};
