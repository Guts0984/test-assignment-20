import * as Y from 'yjs';
import type { Pool, PoolClient } from 'pg';
import { fromPg, type Queryable } from '@docs/db/queryable';
import { loadAccessForWrite } from '@docs/db/sql/acl';
import { lockLease } from '@docs/db/sql/lease';
import { appendUpdate, notifyCommitted } from '@docs/db/sql/log';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { insertSuggestion } from '@docs/db/sql/suggestions';
import { clientIdsOf, loadProtections, recordRejected, registerMention } from '@docs/db/sql/sync';
import { mentionsOfFragment } from '@docs/shared/mentions/from-model';
import { cloneDoc, fragmentOf } from '@docs/shared/doc/build';
import type { ErrorCode } from '@docs/shared/errors/codes';
import { clockRanges, makeFiller } from '@docs/shared/validation/filler';
import { validateUpdate } from '@docs/shared/validation/validate-update';
import type { Clock } from '../../../common/clock';
import type { Host, HostManager } from '../../leases/domain/host-manager';
import { hasDeletions, reconcileThreads } from './threads';

export type SubmitInput = {
  readonly docId: string;
  readonly userId: string;
  /** The sending client instance; with `clientUpdateId` it makes a retry recognisable. */
  readonly tabId: string;
  readonly clientUpdateId: string;
  readonly update: Uint8Array;
};

export type SubmitResult =
  | { readonly status: 'acked'; readonly seq: number; readonly duplicate: boolean }
  | { readonly status: 'rejected'; readonly code: ErrorCode; readonly message: string }
  | { readonly status: 'retry'; readonly code: ErrorCode; readonly retryAfterMs: number };

/** What every connected client of the document must receive after a commit. */
export type Committed = {
  readonly docId: string;
  readonly seq: number;
  readonly kind: 'client' | 'server';
  readonly update: Uint8Array;
  readonly authorId: string;
  readonly aclVersion: number;
  readonly epoch: number;
};

export type EngineDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly manager: HostManager;
  readonly maxUpdateBytes: number;
  readonly maxStructs: number;
  readonly compactionEvery: number;
  readonly versionIdleMs: number;
  readonly retryAfterMs: number;
  readonly emit: (c: Committed) => void;
  readonly threadsChanged: (docId: string) => void;
  readonly mentionDelayMs: number;
};

const LEASE_LOST_TAG = 'LEASE_LOST';
const leaseLost = (): Error => Object.assign(new Error(LEASE_LOST_TAG), { leaseLost: true as const });
const isLeaseLost = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { leaseLost?: unknown }).leaseLost === true;

/** Failures of the bytes themselves: nothing about them is trustworthy, so no placeholder is stored for them. */
const NO_FILLER: ReadonlySet<ErrorCode> = new Set(['UPDATE_TOO_LARGE', 'INVALID_UPDATE', 'CLIENT_ID_FORBIDDEN']);

type Step = { readonly result: SubmitResult; readonly committed?: Committed; readonly applied?: Uint8Array };

export const createWriteEngine = (d: EngineDeps) => {
  const retry = (code: ErrorCode, ms = d.retryAfterMs): SubmitResult => ({ status: 'retry', code, retryAfterMs: ms });

  const attempt = async (tx: Queryable, host: Host, input: SubmitInput): Promise<Step> => {
    const now = d.clock.now();
    const lease = await lockLease(tx, host.docId);
    if (!lease || lease.epoch !== host.epoch || lease.holder === null) throw leaseLost();

    const access = await loadAccessForWrite(tx, host.docId, input.userId);
    if (!access?.role || access.trashed) {
      await recordRejected(tx, { docId: host.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId, code: 'ACCESS_REVOKED', clocks: {}, now });
      return { result: { status: 'rejected', code: 'ACCESS_REVOKED', message: 'You no longer have access to this page' } };
    }

    const known = await tx.query<{ seq: number; kind: string }>(
      'SELECT seq, kind FROM doc_updates WHERE doc_id = $1 AND client_id = $2 AND client_update_id = $3',
      [host.docId, input.tabId, input.clientUpdateId],
    );
    const prior = known.rows[0];
    if (prior?.kind === 'client') return { result: { status: 'acked', seq: prior.seq, duplicate: true } };
    if (prior) {
      const why = await tx.query<{ code: ErrorCode }>('SELECT code FROM rejected_updates WHERE doc_id = $1 AND client_id = $2 AND client_update_id = $3', [host.docId, input.tabId, input.clientUpdateId]);
      return { result: { status: 'rejected', code: why.rows[0]?.code ?? 'INVALID_UPDATE', message: 'This update was rejected earlier' } };
    }

    let verdict = validateUpdate({
      base: host.doc,
      update: input.update,
      sender: { userId: input.userId, role: access.role, allowedClientIds: await clientIdsOf(tx, host.docId, input.userId) },
      directEditBanned: access.directEditBanned,
      protections: await loadProtections(tx, host.docId),
      maxUpdateBytes: d.maxUpdateBytes,
      maxStructs: d.maxStructs,
    });

    // A suggestion id that already has a row is either decided (its marks left the document) or being reused:
    // either way the update must not bring it back. This is what keeps "decided once" true for the text as well.
    if (verdict.ok && verdict.value.newSuggestions.length > 0) {
      const taken = await tx.query<{ id: string }>('SELECT id FROM suggestions WHERE id = ANY($1::uuid[])', [verdict.value.newSuggestions.map((n) => n.sid)]);
      if (taken.rowCount > 0) verdict = { ok: false, error: { code: 'SUGGESTION_ALREADY_DECIDED', message: 'That suggestion was already decided and cannot be reopened' } };
    }

    if (!verdict.ok) {
      const { code, message } = verdict.error;
      if (code === 'MISSING_DEPS') return { result: retry('MISSING_DEPS', 100) };
      const useFiller = !NO_FILLER.has(code);
      const ranges = useFiller ? clockRanges(input.update) : [];
      const clocks = Object.fromEntries(ranges.map((r) => [String(r.client), r.from]));
      await recordRejected(tx, { docId: host.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId, code, clocks, now });
      if (!useFiller) return { result: { status: 'rejected', code, message } };
      const filler = makeFiller(ranges);
      const written = await appendUpdate(tx, {
        docId: host.docId, me: lease.holder, epoch: host.epoch, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId,
        yjsClientId: ranges[0]?.client ?? 1, aclVersion: access.aclVersion, kind: 'server', payload: filler, now,
      });
      if (!written.ok) throw leaseLost();
      await notifyCommitted(tx, host.docId, written.seq);
      return {
        result: { status: 'rejected', code, message },
        committed: { docId: host.docId, seq: written.seq, kind: 'server', update: filler, authorId: input.userId, aclVersion: access.aclVersion, epoch: host.epoch },
        applied: filler,
      };
    }

    if (Y.snapshotContainsUpdate(Y.snapshot(host.doc), input.update)) {
      return { result: { status: 'acked', seq: host.headSeq, duplicate: true } };
    }

    const first = clockRanges(input.update)[0];
    const written = await appendUpdate(tx, {
      docId: host.docId, me: lease.holder, epoch: host.epoch, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId,
      yjsClientId: first?.client ?? 1, aclVersion: access.aclVersion, kind: 'client', payload: input.update, now,
    });
    if (!written.ok) throw leaseLost();
    for (const s of verdict.value.newSuggestions) await insertSuggestion(tx, { id: s.sid, docId: host.docId, authorId: s.authorId, createdSeq: written.seq, now });
    await enqueueOutbox(tx, { kind: 'search-index', dedupeKey: host.docId, payload: { docId: host.docId }, runAfter: new Date(now.getTime() + 2000), now });
    await enqueueOutbox(tx, { kind: 'version-check', dedupeKey: host.docId, payload: { docId: host.docId }, runAfter: new Date(now.getTime() + d.versionIdleMs), now });
    if (written.seq % d.compactionEvery === 0) {
      await enqueueOutbox(tx, { kind: 'compaction', dedupeKey: `${host.docId}:${written.seq}`, payload: { docId: host.docId, upToSeq: written.seq }, runAfter: now, now });
    }
    // A mention creates one delayed notification job, in the same transaction as the edit that typed it.
    if (Buffer.from(input.update).includes('mention')) {
      const after = cloneDoc(host.doc);
      Y.applyUpdate(after, input.update);
      for (const m of mentionsOfFragment(fragmentOf(after))) {
        if (m.userId === input.userId) continue;
        if (await registerMention(tx, { docId: host.docId, mentionId: m.mentionId, recipientId: m.userId, seq: written.seq, now })) {
          await enqueueOutbox(tx, { kind: 'mention-notify', dedupeKey: `${host.docId}:${m.mentionId}:${m.userId}`, payload: { docId: host.docId, mentionId: m.mentionId, recipientId: m.userId, authorId: input.userId }, runAfter: new Date(now.getTime() + d.mentionDelayMs), now });
        }
      }
    }
    await notifyCommitted(tx, host.docId, written.seq);
    return {
      result: { status: 'acked', seq: written.seq, duplicate: false },
      committed: { docId: host.docId, seq: written.seq, kind: 'client', update: input.update, authorId: input.userId, aclVersion: access.aclVersion, epoch: host.epoch },
      applied: input.update,
    };
  };

  const withTx = async (host: Host, input: SubmitInput): Promise<Step> => {
    const client: PoolClient = await d.pool.connect();
    try {
      await client.query('BEGIN');
      const step = await attempt(fromPg(client), host, input);
      await client.query('COMMIT'); // the ack below is only sent after this succeeds
      return step;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  };

  /**
   * Applies one client update on the owner copy. The answer reaches the client only after the
   * transaction has committed, and nothing about this copy's own belief that it is still the owner
   * is trusted: the lease row is locked and compared inside the transaction.
   */
  const submit = (host: Host, input: SubmitInput): Promise<SubmitResult> =>
    d.manager.run(host, async (): Promise<SubmitResult> => {
      if (!d.manager.valid(host)) return retry('LEASE_LOST');
      host.lastActivity = d.clock.now().getTime();
      try {
        const step = await withTx(host, input);
        if (step.applied && step.committed) {
          Y.applyUpdate(host.doc, step.applied, 'commit');
          host.headSeq = Math.max(host.headSeq, step.committed.seq);
          d.emit(step.committed);
          if (hasDeletions(Y.decodeUpdate, step.applied) && (await reconcileThreads(d.pool, host, step.committed.seq))) d.threadsChanged(host.docId);
        }
        return step.result;
      } catch (e) {
        if (isLeaseLost(e) || (e as { message?: string }).message?.includes('LEASE_FENCE')) {
          d.manager.drop(host, 'lease lost during a write');
          return retry('LEASE_LOST');
        }
        return retry('INTERNAL', 500);
      }
    });

  return { submit };
};

export type WriteEngine = ReturnType<typeof createWriteEngine>;
