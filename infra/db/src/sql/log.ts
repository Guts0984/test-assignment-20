import type { Queryable } from '../queryable';
import { lockLease } from './lease';

export type AppendInput = {
  readonly docId: string;
  readonly me: string;
  readonly epoch: number;
  readonly clientId: string;
  readonly clientUpdateId: string;
  readonly authorId: string;
  readonly yjsClientId: number;
  readonly aclVersion: number;
  readonly kind: 'client' | 'server';
  readonly payload: Uint8Array;
  readonly now: Date;
};

export type AppendResult =
  | { readonly ok: true; readonly seq: number; readonly duplicate: boolean }
  | { readonly ok: false; readonly reason: 'LEASE_LOST' };

/**
 * The write at the centre of the system. Must run inside a transaction. It locks the lease row and
 * checks holder and epoch, so a paused copy that wakes up with an old epoch writes nothing, then
 * inserts idempotently with a gapless per-document sequence number.
 */
export const appendUpdate = async (q: Queryable, p: AppendInput): Promise<AppendResult> => {
  const lease = await lockLease(q, p.docId);
  if (!lease || lease.holder !== p.me || lease.epoch !== p.epoch) return { ok: false, reason: 'LEASE_LOST' };

  const dup = await q.query<{ seq: number }>(
    'SELECT seq FROM doc_updates WHERE doc_id = $1 AND client_id = $2 AND client_update_id = $3',
    [p.docId, p.clientId, p.clientUpdateId],
  );
  const known = dup.rows[0];
  if (known) return { ok: true, seq: known.seq, duplicate: true };

  const next = await q.query<{ seq: number }>(
    `INSERT INTO doc_counters (doc_id, next_seq) VALUES ($1, 2)
     ON CONFLICT (doc_id) DO UPDATE SET next_seq = doc_counters.next_seq + 1
     RETURNING next_seq - 1 AS seq`,
    [p.docId],
  );
  const seq = next.rows[0]?.seq;
  if (seq === undefined) throw new Error('doc_counters returned no row');

  await q.query(
    `INSERT INTO doc_updates (doc_id, seq, client_id, client_update_id, author_id, yjs_client_id, lease_epoch, acl_version, kind, payload, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [p.docId, seq, p.clientId, p.clientUpdateId, p.authorId, p.yjsClientId, p.epoch, p.aclVersion, p.kind, Buffer.from(p.payload), p.now],
  );
  return { ok: true, seq, duplicate: false };
};

export type LoggedRow = { readonly seq: number; readonly authorId: string; readonly yjsClientId: number; readonly leaseEpoch: number; readonly payload: Uint8Array; readonly createdAt: Date };

type LoggedDb = { seq: number; author_id: string; yjs_client_id: number; lease_epoch: number; payload: Buffer; created_at: Date };

export const readLog = async (q: Queryable, docId: string, afterSeq: number, upToSeq = 2147483647): Promise<readonly LoggedRow[]> => {
  const r = await q.query<LoggedDb>(
    `SELECT seq, author_id, yjs_client_id, lease_epoch, payload, created_at
       FROM doc_updates WHERE doc_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq`,
    [docId, afterSeq, upToSeq],
  );
  return r.rows.map((x) => ({ seq: x.seq, authorId: x.author_id, yjsClientId: x.yjs_client_id, leaseEpoch: x.lease_epoch, payload: new Uint8Array(x.payload), createdAt: x.created_at }));
};

export const headSeq = async (q: Queryable, docId: string): Promise<number> => {
  const r = await q.query<{ n: number | null }>('SELECT max(seq)::int AS n FROM doc_updates WHERE doc_id = $1', [docId]);
  return r.rows[0]?.n ?? 0;
};

export type SnapshotRow = { readonly upToSeq: number; readonly state: Uint8Array; readonly authorship: unknown };

export const latestSnapshot = async (q: Queryable, docId: string, atOrBelow = 2147483647): Promise<SnapshotRow | undefined> => {
  const r = await q.query<{ up_to_seq: number; state: Buffer; authorship: unknown }>(
    'SELECT up_to_seq, state, authorship FROM snapshots WHERE doc_id = $1 AND up_to_seq <= $2 ORDER BY up_to_seq DESC LIMIT 1',
    [docId, atOrBelow],
  );
  const row = r.rows[0];
  return row ? { upToSeq: row.up_to_seq, state: new Uint8Array(row.state), authorship: row.authorship } : undefined;
};

/** Idempotent: a repeated or concurrent compaction of the same point stores one snapshot. */
export const insertSnapshot = async (
  q: Queryable,
  p: { docId: string; upToSeq: number; state: Uint8Array; authorship: unknown; now: Date },
): Promise<boolean> => {
  const r = await q.query(
    `INSERT INTO snapshots (doc_id, up_to_seq, state, authorship, created_at) VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (doc_id, up_to_seq) DO NOTHING`,
    [p.docId, p.upToSeq, Buffer.from(p.state), JSON.stringify(p.authorship), p.now],
  );
  return r.rowCount === 1;
};

/** Tells every api copy that `seq` of this document is committed (delivered when the transaction commits). */
export const notifyCommitted = async (q: Queryable, docId: string, seq: number): Promise<void> => {
  await q.query('SELECT pg_notify($1, $2)', ['doc_committed', `${docId}:${seq}`]);
};
