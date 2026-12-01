import * as Y from 'yjs';
import type { Pool } from 'pg';
import { withTransaction, type Queryable } from '@docs/db/queryable';
import { loadAccessForWrite } from '@docs/db/sql/acl';
import { lockLease } from '@docs/db/sql/lease';
import { appendUpdate, notifyCommitted } from '@docs/db/sql/log';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { insertSuggestion } from '@docs/db/sql/suggestions';
import { clientIdsOf, loadProtections, recordRejected, recordRejectedSampled, registerMention } from '@docs/db/sql/sync';
import { mentionsOfFragment } from '@docs/shared/mentions/from-model';
import { cloneDoc, fragmentOf } from '@docs/shared/doc/build';
import type { ErrorCode } from '@docs/shared/errors/codes';
import { clockRanges, makeFiller } from '@docs/shared/validation/filler';
import { reject } from '@docs/shared/validation/types';
import { validateUpdate } from '@docs/shared/validation/validate-update';
import type { Clock } from '../../../common/clock';
import type { Host, HostManager } from '../../leases/domain/host-manager';
import { earlierAnswer, placeholderFor } from './placeholder';
import { hasDeletions, reconcileThreads } from './threads';
export type SubmitInput = {
  readonly docId: string;
  readonly userId: string;
  /** The sending client instance; with `clientUpdateId` it makes a retry recognisable. */
  readonly tabId: string;
  readonly clientUpdateId: string;
  readonly update: Uint8Array;
  /** The edit was too large to send: `update` only names its clocks. */
  readonly abandoned?: boolean | undefined;
};

export type SubmitResult =
  | { readonly status: 'acked'; readonly seq: number; readonly duplicate: boolean }
  | { readonly status: 'rejected'; readonly code: ErrorCode; readonly message: string; readonly placeholder: boolean }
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


type Step = { readonly result: SubmitResult; readonly committed?: Committed; readonly applied?: Uint8Array };

export const createWriteEngine = (d: EngineDeps) => {
  const retry = (code: ErrorCode, ms = d.retryAfterMs): SubmitResult => ({ status: 'retry', code, retryAfterMs: ms });

  const attempt = async (tx: Queryable, host: Host, input: SubmitInput): Promise<Step> => {
    const now = d.clock.now();
    const lease = await lockLease(tx, host.docId);
    if (!lease || lease.epoch !== host.epoch || lease.holder === null) throw leaseLost();

    const access = await loadAccessForWrite(tx, host.docId, input.userId);
    const prior = await earlierAnswer(tx, input);
    if (prior) return { result: prior };
    if (!access?.role || access.trashed) {
      await recordRejected(tx, { docId: host.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId, code: 'ACCESS_REVOKED', clocks: {}, placeholder: false, now });
      return { result: { status: 'rejected', code: 'ACCESS_REVOKED', message: 'You no longer have access to this page', placeholder: false } };
    }

    const sender = { userId: input.userId, role: access.role, allowedClientIds: await clientIdsOf(tx, host.docId, input.userId) };
    let verdict = input.abandoned
      ? reject('UPDATE_TOO_LARGE', `Updates may be at most ${d.maxUpdateBytes} bytes`)
      : validateUpdate({
          base: host.doc, update: input.update, sender, directEditBanned: access.directEditBanned, protections: await loadProtections(tx, host.docId),
          maxUpdateBytes: d.maxUpdateBytes, maxStructs: d.maxStructs,
        });

    // A suggestion id that already has a row is either decided (its marks left the document) or being reused:
    // either way the update must not bring it back. This is what keeps "decided once" true for the text as well.
    if (verdict.ok && verdict.value.newSuggestions.length > 0) {
      const taken = await tx.query<{ id: string }>('SELECT id FROM suggestions WHERE id = ANY($1::uuid[])', [verdict.value.newSuggestions.map((n) => n.sid)]);
      if (taken.rowCount > 0) verdict = reject('SUGGESTION_ALREADY_DECIDED', 'That suggestion was already decided and cannot be reopened');
    }

    if (!verdict.ok) {
      const { code, message } = verdict.error;
      if (code === 'MISSING_DEPS') return { result: retry('MISSING_DEPS', 100) };
      const gap = placeholderFor(host.doc, input.update, sender);
      if (gap === 'wait') return { result: retry('MISSING_DEPS', 100) };
      const placeholder = gap !== 'none';
      const ranges = placeholder ? gap.clocks : [];
      const clocks = Object.fromEntries(ranges.map((r) => [String(r.client), r.from]));
      // people who may not edit at all stay visible to the admin, but one row per window, not one per attempt
      if (code === 'ROLE_FORBIDDEN') await recordRejectedSampled(tx, { docId: host.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId, code, clocks, placeholder, now, windowMs: 600_000 });
      else await recordRejected(tx, { docId: host.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId, code, clocks, placeholder, now });
      if (ranges.length === 0) return { result: { status: 'rejected', code, message, placeholder } }; // nothing to close: no row, nothing to broadcast
      const filler = placeholder ? gap.update : makeFiller([]);
      const written = await appendUpdate(tx, {
        docId: host.docId, me: lease.holder, epoch: host.epoch, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId,
        yjsClientId: ranges[0]?.client ?? 1, aclVersion: access.aclVersion, kind: 'server', payload: filler, now,
      });
      if (!written.ok) throw leaseLost();
      await notifyCommitted(tx, host.docId, written.seq);
      return {
        result: { status: 'rejected', code, message, placeholder },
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

  // the ack is only sent after this has committed
  const withTx = (host: Host, input: SubmitInput): Promise<Step> => withTransaction(d.pool, (tx) => attempt(tx, host, input));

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
