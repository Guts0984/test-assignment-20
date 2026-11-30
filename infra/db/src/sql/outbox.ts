import type { Queryable } from '../queryable';

export type OutboxJob = { readonly id: number; readonly kind: string; readonly payload: unknown; readonly attempts: number };

/** Written in the same transaction as the change it announces; one pending row per (kind, key). */
export const enqueueOutbox = async (
  q: Queryable,
  p: { kind: string; dedupeKey: string; payload: unknown; runAfter: Date; now: Date },
): Promise<boolean> => {
  const r = await q.query(
    `INSERT INTO outbox (kind, dedupe_key, payload, state, run_after, attempts, created_at)
     VALUES ($1, $2, $3::jsonb, 'pending', $4, 0, $5)
     ON CONFLICT (kind, dedupe_key) WHERE state = 'pending' DO NOTHING`,
    [p.kind, p.dedupeKey, JSON.stringify(p.payload), p.runAfter, p.now],
  );
  return r.rowCount === 1;
};

/**
 * Claims due rows for `visibilityMs`. Several workers may call this at once: SKIP LOCKED gives
 * each row to one of them, and an abandoned claim becomes claimable again after it lapses, which
 * is also how jobs lost with Redis are re-enqueued.
 */
export const claimOutbox = async (
  q: Queryable,
  p: { now: Date; batch: number; visibilityMs: number },
): Promise<readonly OutboxJob[]> => {
  const r = await q.query<{ id: number; kind: string; payload: unknown; attempts: number }>(
    `WITH c AS (
       SELECT id FROM outbox
        WHERE state = 'pending' AND run_after <= $1 AND (claimed_until IS NULL OR claimed_until < $1)
        ORDER BY run_after, id LIMIT $2
        FOR UPDATE SKIP LOCKED)
     UPDATE outbox o SET claimed_until = $3, attempts = o.attempts + 1
       FROM c WHERE o.id = c.id
     RETURNING o.id, o.kind, o.payload, o.attempts`,
    [p.now, p.batch, new Date(p.now.getTime() + p.visibilityMs)],
  );
  return r.rows.map((x) => ({ id: x.id, kind: x.kind, payload: x.payload, attempts: x.attempts }));
};

export const markOutboxDone = async (q: Queryable, id: number): Promise<boolean> => {
  const r = await q.query("UPDATE outbox SET state = 'done', claimed_until = NULL WHERE id = $1 AND state = 'pending'", [id]);
  return r.rowCount === 1;
};

/** Records a failed attempt; past `maxAttempts` the row becomes `failed` and shows up for admins. */
export const markOutboxFailure = async (
  q: Queryable,
  p: { id: number; error: string; maxAttempts: number; retryAt: Date },
): Promise<'retry' | 'failed'> => {
  const r = await q.query<{ state: 'pending' | 'failed' }>(
    `UPDATE outbox
        SET last_error = $2,
            state = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
            claimed_until = NULL,
            run_after = CASE WHEN attempts >= $3 THEN run_after ELSE $4 END
      WHERE id = $1 AND state = 'pending' RETURNING state`,
    [p.id, p.error.slice(0, 2000), p.maxAttempts, p.retryAt],
  );
  return r.rows[0]?.state === 'failed' ? 'failed' : 'retry';
};

export const retryFailedOutbox = async (q: Queryable, id: number, now: Date): Promise<boolean> => {
  const r = await q.query(
    "UPDATE outbox SET state = 'pending', attempts = 0, claimed_until = NULL, run_after = $2, last_error = NULL WHERE id = $1 AND state = 'failed'",
    [id, now],
  );
  return r.rowCount === 1;
};

export const listFailedOutbox = async (q: Queryable) => {
  const r = await q.query<{ id: number; kind: string; last_error: string | null; attempts: number; created_at: Date }>(
    "SELECT id, kind, last_error, attempts, created_at FROM outbox WHERE state = 'failed' ORDER BY id",
  );
  return r.rows;
};

/** Keeps a job that is not finished (waiting for a time rule) and runs it again at `runAfter`. */
export const rescheduleOutbox = async (q: Queryable, p: { id: number; runAfter: Date }): Promise<boolean> =>
  (await q.query("UPDATE outbox SET run_after = $2, claimed_until = NULL, attempts = 0 WHERE id = $1 AND state = 'pending'", [p.id, p.runAfter])).rowCount === 1;
