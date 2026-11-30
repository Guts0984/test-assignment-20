import * as Y from 'yjs';
import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { loadAccess } from '@docs/db/sql/acl';
import { loadDocState } from '@docs/db/sql/doc-state';
import { headSeq, latestSnapshot, readLog } from '@docs/db/sql/log';
import { readLease } from '@docs/db/sql/lease';
import { recordRejected, registerClient } from '@docs/db/sql/sync';
import { ok } from '@docs/shared/result/result';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { Limiter } from '../../limits/limiter';
import type { HostManager } from '../../leases/domain/host-manager';
import type { InternalClient } from './internal';
import type { Command, CommandResult } from '@docs/shared/protocol/commands';
import type { CommandEngine } from './command-engine';
import { earlierAnswer } from './placeholder';
import type { SubmitInput, SubmitResult, WriteEngine } from './write-engine';

export type SyncConfig = {
  readonly updatesPerSec: number;
  readonly updatesBurst: number;
  readonly maxUpdateBytes: number;
  readonly pollMs: number;
  /** Beyond this many missed updates, send the whole state instead of replaying them. */
  readonly maxCatchUpRows: number;
};

export type SyncDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly manager: HostManager;
  readonly engine: WriteEngine;
  readonly commands: CommandEngine;
  readonly limiter: Limiter;
  readonly internal: InternalClient;
  readonly config: SyncConfig;
};

/**
 * What a client behind the head needs, as ONE binary payload: the whole state, or the missed updates
 * merged into a single update. (Socket.IO refuses messages with many separate binary attachments.)
 * After applying it the client is exactly at `headSeq`.
 */
export type CatchUp = { readonly state?: Uint8Array; readonly updates: readonly never[]; readonly headSeq: number };

const retry = (ms: number): SubmitResult => ({ status: 'retry', code: 'LEASE_LOST', retryAfterMs: ms });

export const createSyncService = (d: SyncDeps) => {
  const q = fromPg(d.pool);

  const catchUp = async (docId: string, lastSeq: number): Promise<CatchUp> => {
    const head = await headSeq(q, docId);
    const snap = await latestSnapshot(q, docId);
    const tailable = lastSeq >= (snap?.upToSeq ?? 0) && lastSeq <= head && head - lastSeq <= d.config.maxCatchUpRows;
    if (tailable) {
      const rows = await readLog(q, docId, lastSeq);
      const last = rows[rows.length - 1];
      if (!last) return { updates: [], headSeq: lastSeq };
      return { state: Y.mergeUpdates(rows.map((r) => r.payload)), updates: [], headSeq: last.seq };
    }
    const { doc, headSeq: h } = await loadDocState(q, docId);
    return { state: Y.encodeStateAsUpdate(doc), updates: [], headSeq: h };
  };

  /** Who may join: anyone who can read the page. Also gives the caller its server-assigned Yjs client id. */
  const authorizeJoin = async (user: { id: string }, input: { docId: string; tabId: string; yjsClientId?: number | null | undefined }): Promise<Outcome<{ yjsClientId: number; role: NonNullable<Awaited<ReturnType<typeof loadAccess>>>['role']; directEditBanned: boolean; aclVersion: number }>> => {
    const access = await loadAccess(q, input.docId, user.id);
    if (!access?.role || access.trashed) return fail('NOT_FOUND', 'Page not found');
    const yjsClientId = await registerClient(q, { docId: input.docId, userId: user.id, tabId: input.tabId, known: input.yjsClientId ?? undefined, now: d.clock.now() });
    return ok({ yjsClientId, role: access.role, directEditBanned: access.directEditBanned, aclVersion: access.aclVersion });
  };

  const epochOf = async (docId: string): Promise<number> => (await readLease(q, docId))?.epoch ?? 0;

  const read = async (user: { id: string }, docId: string, fromSeq: number): Promise<Outcome<CatchUp>> => {
    const access = await loadAccess(q, docId, user.id);
    if (!access?.role || access.trashed) return fail('NOT_FOUND', 'Page not found');
    return ok(await catchUp(docId, fromSeq));
  };

  /**
   * One edit from a client. Limits are applied first (cheap and shared by all copies), then the edit
   * goes to whichever copy owns the document: this one, or the holder named in the lease row.
   */
  const submit = async (input: SubmitInput): Promise<SubmitResult> => {
    // A retry of something already committed is an immutable fact: answer it from the log on whichever copy
    // received it, without the rate budget, the owner or its write queue (after a dropped connection this is
    // the hottest path there is).
    const prior = await earlierAnswer(q, input);
    if (prior) return prior;

    const gate = await d.limiter.consume(`upd:${input.userId}`, { capacity: d.config.updatesBurst, refillPerSec: d.config.updatesPerSec });
    if (!gate.allowed) return { status: 'retry', code: 'RATE_LIMITED', retryAfterMs: Math.max(50, gate.retryAfterMs) };
    if (input.update.byteLength > d.config.maxUpdateBytes) {
      await recordRejected(q, { docId: input.docId, clientId: input.tabId, clientUpdateId: input.clientUpdateId, authorId: input.userId, code: 'UPDATE_TOO_LARGE', clocks: {}, placeholder: false, now: d.clock.now() });
      return { status: 'rejected', code: 'UPDATE_TOO_LARGE', message: `Updates may be at most ${d.config.maxUpdateBytes} bytes`, placeholder: false };
    }

    const owner = await d.manager.acquireOrLocate(input.docId);
    if (owner.kind === 'local') return d.engine.submit(owner.host, input);
    if (owner.kind === 'unavailable' || !owner.addr) return retry(d.config.pollMs);
    try {
      return await d.internal.forward(owner.addr, input);
    } catch {
      return retry(d.config.pollMs); // the holder did not answer in time: the next attempt may find its lease expired
    }
  };

  /** Applied when a forwarded edit arrives from another copy: only if this copy really owns the document. */
  const submitForwarded = async (input: SubmitInput): Promise<SubmitResult> => {
    const owner = await d.manager.acquireOrLocate(input.docId);
    return owner.kind === 'local' ? d.engine.submit(owner.host, input) : retry(d.config.pollMs);
  };

  /** Runs a document command on whichever copy owns the document. */
  const runCommand = async (userId: string, docId: string, command: Command): Promise<CommandResult> => {
    const owner = await d.manager.acquireOrLocate(docId);
    if (owner.kind === 'local') return d.commands.execute(owner.host, userId, command);
    if (owner.kind === 'unavailable' || !owner.addr) return { ok: false, code: 'NOT_FOUND', message: 'Page not found' };
    try {
      return await d.internal.command(owner.addr, docId, userId, command);
    } catch {
      return { ok: false, code: 'LEASE_LOST', message: 'The document is changing owner; try again' };
    }
  };

  /** A command forwarded from another copy: only if this copy really owns the document. */
  const runForwardedCommand = async (userId: string, docId: string, command: Command): Promise<CommandResult> => {
    const owner = await d.manager.acquireOrLocate(docId);
    return owner.kind === 'local' ? d.commands.execute(owner.host, userId, command) : { ok: false, code: 'LEASE_LOST', message: 'The document is changing owner; try again' };
  };

  return { runCommand, runForwardedCommand, authorizeJoin, catchUp, epochOf, read, submit, submitForwarded };
};

export type SyncService = ReturnType<typeof createSyncService>;
