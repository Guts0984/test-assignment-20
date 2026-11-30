import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { requestHandoff } from '@docs/db/sql/lease';
import { listFailedOutbox, retryFailedOutbox } from '@docs/db/sql/outbox';
import { liveInstances } from '@docs/db/sql/sync';
import { ok } from '@docs/shared/result/result';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';

export type AdminDeps = { readonly pool: Pool; readonly clock: Clock; readonly liveWithinMs: number };

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Read-mostly views for service admins, plus the two operator actions: retry a failed job, move a document to another copy. */
export const createAdminService = (d: AdminDeps) => {
  const q = fromPg(d.pool);

  const leases = async (p: { limit: number; offset: number }) =>
    ok(
      (
        await q.query<{ doc_id: string; holder: string | null; epoch: number; expires_at: Date }>(
          'SELECT doc_id, holder, epoch, expires_at FROM doc_leases ORDER BY expires_at DESC, doc_id LIMIT $1 OFFSET $2',
          [p.limit, p.offset],
        )
      ).rows.map((r) => ({ docId: r.doc_id, holder: r.holder, epoch: r.epoch, expiresAt: iso(r.expires_at) })),
    );

  const leaseEvents = async (p: { limit: number; offset: number; docId?: string | undefined }) =>
    ok(
      (
        await q.query<{ doc_id: string; from_holder: string | null; to_holder: string | null; epoch: number; reason: string; start_seq: number; at: Date }>(
          'SELECT doc_id, from_holder, to_holder, epoch, reason, start_seq, at FROM lease_events WHERE ($3::uuid IS NULL OR doc_id = $3) ORDER BY at DESC, id DESC LIMIT $1 OFFSET $2',
          [p.limit, p.offset, p.docId ?? null],
        )
      ).rows.map((r) => ({ docId: r.doc_id, fromHolder: r.from_holder, toHolder: r.to_holder, epoch: r.epoch, reason: r.reason, startSeq: r.start_seq, at: r.at.toISOString() })),
    );

  const instances = async () => {
    const now = d.clock.now();
    const live = new Set((await liveInstances(q, now, d.liveWithinMs)).map((i) => i.id));
    const rows = await q.query<{ id: string; addr: string; heartbeat_at: Date }>('SELECT id, addr, heartbeat_at FROM api_instances ORDER BY heartbeat_at DESC LIMIT 50');
    return ok(rows.rows.map((r) => ({ id: r.id, addr: r.addr, heartbeatAt: r.heartbeat_at.toISOString(), live: live.has(r.id) })));
  };

  const rejected = async (p: { limit: number; offset: number; docId?: string | undefined }) =>
    ok(
      (
        await q.query<{ id: string; doc_id: string; author_id: string; code: string; at: Date }>(
          'SELECT id, doc_id, author_id, code, at FROM rejected_updates WHERE ($3::uuid IS NULL OR doc_id = $3) ORDER BY at DESC, id LIMIT $1 OFFSET $2',
          [p.limit, p.offset, p.docId ?? null],
        )
      ).rows.map((r) => ({ id: r.id, docId: r.doc_id, authorId: r.author_id, code: r.code, at: r.at.toISOString() })),
    );

  const failedJobs = async () =>
    ok((await listFailedOutbox(q)).map((j) => ({ id: j.id, kind: j.kind, attempts: j.attempts, lastError: j.last_error, createdAt: j.created_at.toISOString() })));

  const retryJob = async (id: number): Promise<Outcome<null>> => ((await retryFailedOutbox(q, id, d.clock.now())) ? ok(null) : fail('NOT_FOUND', 'No failed job with this id'));

  /** Asks the current holder to hand the document to `target` at its next renewal; the lease fence still decides who may write. */
  const moveDoc = async (docId: string, target: string): Promise<Outcome<null>> => {
    const live = await liveInstances(q, d.clock.now(), d.liveWithinMs);
    if (!live.some((i) => i.id === target)) return fail('VALIDATION_FAILED', 'The target is not a live api copy');
    return (await requestHandoff(q, docId, target)) ? ok(null) : fail('CONFLICT', 'The document is not currently held by another copy');
  };

  return { leases, leaseEvents, instances, rejected, failedJobs, retryJob, moveDoc };
};

export type AdminService = ReturnType<typeof createAdminService>;
