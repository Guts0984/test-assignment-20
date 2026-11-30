import type { Queryable } from '../queryable';

/** Moves the shared test clock (absolute offset in ms) and tells every listening process. */
export const setTestClock = async (q: Queryable, offsetMs: number): Promise<void> => {
  await q.query('UPDATE test_clock SET offset_ms = $1 WHERE id = 1', [offsetMs]);
  await q.query('SELECT pg_notify($1, $2)', ['test_clock', String(offsetMs)]);
};

export const readTestClock = async (q: Queryable): Promise<number> =>
  Number((await q.query<{ offset_ms: string }>('SELECT offset_ms FROM test_clock WHERE id = 1')).rows[0]?.offset_ms ?? 0);
