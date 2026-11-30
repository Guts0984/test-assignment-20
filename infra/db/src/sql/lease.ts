import type { Pool } from 'pg';
import { withTransaction, type Queryable } from '../queryable';

export type Lease = {
  readonly docId: string;
  readonly holder: string | null;
  readonly holderAddr: string | null;
  readonly epoch: number;
  readonly expiresAt: Date;
  readonly handoffTo: string | null;
};

type LeaseRow = { doc_id: string; holder: string | null; holder_addr: string | null; epoch: number; expires_at: Date; handoff_to: string | null };

const toLease = (r: LeaseRow): Lease => ({
  docId: r.doc_id,
  holder: r.holder,
  holderAddr: r.holder_addr,
  epoch: r.epoch,
  expiresAt: r.expires_at,
  handoffTo: r.handoff_to,
});

export const readLease = async (q: Queryable, docId: string): Promise<Lease | undefined> => {
  const r = await q.query<LeaseRow>('SELECT * FROM doc_leases WHERE doc_id = $1', [docId]);
  const row = r.rows[0];
  return row ? toLease(row) : undefined;
};

/** Locks the lease row for the rest of the transaction. Every write transaction starts here. */
export const lockLease = async (q: Queryable, docId: string): Promise<Lease | undefined> => {
  const r = await q.query<LeaseRow>('SELECT * FROM doc_leases WHERE doc_id = $1 FOR UPDATE', [docId]);
  const row = r.rows[0];
  return row ? toLease(row) : undefined;
};

export type AcquireInput = {
  readonly docId: string;
  readonly me: string;
  readonly addr: string;
  readonly now: Date;
  readonly ttlMs: number;
  readonly reason: 'acquire' | 'takeover' | 'handoff';
};

/**
 * Takes the lease if it is free or expired and returns the new epoch; undefined if someone else
 * holds a live lease (or it is reserved for a handoff target). The epoch only ever increases.
 */
export const acquireLease = async (pool: Pool, p: AcquireInput): Promise<number | undefined> =>
  withTransaction(pool, async (q) => {
    await q.query(
      `INSERT INTO doc_leases (doc_id, holder, holder_addr, epoch, expires_at)
       VALUES ($1, NULL, NULL, 0, 'epoch') ON CONFLICT (doc_id) DO NOTHING`,
      [p.docId],
    );
    const before = await lockLease(q, p.docId);
    const expiresAt = new Date(p.now.getTime() + p.ttlMs);
    const r = await q.query<{ epoch: number }>(
      `UPDATE doc_leases
          SET holder = $2, holder_addr = $3, epoch = epoch + 1, expires_at = $5, handoff_to = NULL
        WHERE doc_id = $1
          AND (expires_at < $4
               OR (holder IS NULL AND (handoff_to IS NULL OR handoff_to = $2)))
        RETURNING epoch`,
      [p.docId, p.me, p.addr, p.now, expiresAt],
    );
    const reason = before?.holder === null && before.handoffTo === p.me ? 'handoff' : p.reason;
    const epoch = r.rows[0]?.epoch;
    if (epoch === undefined) return undefined;
    await q.query(
      `INSERT INTO lease_events (doc_id, from_holder, to_holder, epoch, reason, start_seq, at)
       VALUES ($1, $2, $3, $4, $5, COALESCE((SELECT next_seq FROM doc_counters WHERE doc_id = $1), 1), $6)`,
      [p.docId, before?.holder ?? null, p.me, epoch, reason, p.now],
    );
    return epoch;
  });

export type RenewResult = { readonly handoffTo: string | null } | undefined;

/** Extends the lease only while this copy still holds it under this epoch. */
export const renewLease = async (
  q: Queryable,
  p: { docId: string; me: string; epoch: number; now: Date; ttlMs: number },
): Promise<RenewResult> => {
  const r = await q.query<{ handoff_to: string | null }>(
    `UPDATE doc_leases SET expires_at = $4
      WHERE doc_id = $1 AND holder = $2 AND epoch = $3
      RETURNING handoff_to`,
    [p.docId, p.me, p.epoch, new Date(p.now.getTime() + p.ttlMs)],
  );
  const row = r.rows[0];
  return row ? { handoffTo: row.handoff_to } : undefined;
};

/** Gives the lease up; with a handoff target it stays reserved for it for `graceMs`. */
export const releaseLease = async (
  q: Queryable,
  p: { docId: string; me: string; epoch: number; now: Date; graceMs: number },
): Promise<boolean> => {
  const r = await q.query(
    `WITH prev AS (SELECT handoff_to FROM doc_leases WHERE doc_id = $1 AND holder = $2 AND epoch = $3 FOR UPDATE),
          rel AS (
            UPDATE doc_leases
               SET holder = NULL, holder_addr = NULL,
                   expires_at = CASE WHEN handoff_to IS NULL THEN $4::timestamptz ELSE $5::timestamptz END
             WHERE doc_id = $1 AND holder = $2 AND epoch = $3
            RETURNING doc_id)
     INSERT INTO lease_events (doc_id, from_holder, to_holder, epoch, reason, start_seq, at)
     SELECT $1, $2, NULL, $3, CASE WHEN prev.handoff_to IS NULL THEN 'release' ELSE 'handoff' END,
            COALESCE((SELECT next_seq FROM doc_counters WHERE doc_id = $1), 1), $4
       FROM prev JOIN rel ON true`,
    [p.docId, p.me, p.epoch, p.now, new Date(p.now.getTime() + p.graceMs)],
  );
  return r.rowCount === 1;
};

export const requestHandoff = async (q: Queryable, docId: string, target: string): Promise<boolean> => {
  const r = await q.query('UPDATE doc_leases SET handoff_to = $2 WHERE doc_id = $1 AND holder IS NOT NULL AND holder <> $2', [docId, target]);
  return r.rowCount === 1;
};
