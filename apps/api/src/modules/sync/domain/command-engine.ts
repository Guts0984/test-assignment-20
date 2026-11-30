import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import type { Pool, PoolClient } from 'pg';
import { fromPg, type Queryable } from '@docs/db/queryable';
import { loadAccessForWrite } from '@docs/db/sql/acl';
import { endProtectedSection, getVersion, insertProtectedSection, insertVersion, listProtections, listThreadsWithComments, loadLogForAuthorship, loadOverrides, reattachThread, upsertOverrides } from '@docs/db/sql/collab';
import { loadDocState } from '@docs/db/sql/doc-state';
import { lockLease } from '@docs/db/sql/lease';
import { appendUpdate, notifyCommitted } from '@docs/db/sql/log';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { decideSuggestion } from '@docs/db/sql/suggestions';
import { loadProtections, registerClient } from '@docs/db/sql/sync';
import { atLeast, type Role } from '@docs/shared/access/roles';
import { anchorAt, locate } from '@docs/shared/anchors/anchors';
import { applyOverrides, authorshipRuns, indexLog } from '@docs/shared/authorship/authorship';
import { restoreOverrides } from '@docs/shared/authorship/restore';
import { cloneDoc, captureUpdate, fragmentOf, topBlocks } from '@docs/shared/doc/build';
import { replaceFragment } from '@docs/shared/doc/replace';
import { SECTION_ATTR } from '@docs/shared/doc/schema';
import type { ErrorCode } from '@docs/shared/errors/codes';
import type { Command, CommandResult } from '@docs/shared/protocol/commands';
import { applyDecision } from '@docs/shared/suggestions/decide';
import { validateUpdate } from '@docs/shared/validation/validate-update';
import type { Clock } from '../../../common/clock';
import type { Host, HostManager } from '../../leases/domain/host-manager';
import { hasDeletions, reconcileThreads } from './threads';
import type { Committed } from './write-engine';

export type CommandDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly manager: HostManager;
  readonly maxUpdateBytes: number;
  readonly maxStructs: number;
  readonly emit: (c: Committed) => void;
  readonly threadsChanged: (docId: string) => void;
};

const LEASE_LOST = 'LEASE_LOST';
const refuse = (code: ErrorCode, message: string, current?: string): CommandResult => ({ ok: false, code, message, ...(current ? { current } : {}) });
const abort = (result: CommandResult): Error => Object.assign(new Error('command aborted'), { aborted: result });
const abortedResult = (e: unknown): CommandResult | undefined => (typeof e === 'object' && e !== null && 'aborted' in e ? ((e as { aborted: CommandResult }).aborted) : undefined);
const leaseLost = (e: unknown): boolean => (e instanceof Error && (e.message === LEASE_LOST || e.message.includes('LEASE_FENCE'))) || false;

/** Server-made edits are written under a per-user client id of their own, so authorship is exact. */
export const commandTabId = (userId: string): string => {
  const h = createHash('sha1').update(`command:${userId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

type Plan = {
  readonly mutate: (scratch: Y.Doc) => void;
  /** Runs after the update has its sequence number, in the same transaction. */
  readonly after: (tx: Queryable, seq: number, scratch: Y.Doc) => Promise<Record<string, unknown> | undefined>;
};

export const createCommandEngine = (d: CommandDeps) => {
  const prepare = async (tx: Queryable, host: Host, role: Role, userId: string, cmd: Command, now: Date): Promise<Plan | CommandResult> => {
    const docId = host.docId;
    switch (cmd.type) {
      case 'protect': {
        if (role !== 'owner') return refuse('FORBIDDEN', 'Only the page owner can protect sections');
        const blocks = topBlocks(host.doc).filter((b): b is Y.XmlElement => b instanceof Y.XmlElement && cmd.blockIds.includes(String(b.getAttribute('bid'))));
        if (blocks.length === 0) return refuse('NOT_FOUND', 'None of those blocks exist');
        if (blocks.some((b) => b.getAttribute(SECTION_ATTR) !== undefined)) return refuse('CONFLICT', 'A block is already in a protected section');
        const editors = (await tx.query<{ user_id: string }>("SELECT user_id FROM page_access WHERE page_id = $1 AND role = 'editor' AND user_id = ANY($2::uuid[])", [docId, cmd.allowedUserIds])).rows.map((r) => r.user_id);
        if (editors.length !== new Set(cmd.allowedUserIds).size) return refuse('SHARE_TARGET_NOT_MEMBER', 'Only people who can edit this page can be allowed into a protected section');
        const sectionId = randomUUID();
        const bids = new Set(blocks.map((b) => String(b.getAttribute('bid'))));
        return {
          mutate: (s) => {
            for (const b of topBlocks(s)) if (b instanceof Y.XmlElement && bids.has(String(b.getAttribute('bid')))) b.setAttribute(SECTION_ATTR, sectionId);
          },
          after: async (t, seq) => {
            await insertProtectedSection(t, { id: sectionId, docId, createdBy: userId, fromSeq: seq, editors, now });
            return { sectionId };
          },
        };
      }
      case 'unprotect': {
        if (role !== 'owner') return refuse('FORBIDDEN', 'Only the page owner can remove protection');
        if (!(await listProtections(tx, docId)).some((p) => p.id === cmd.sectionId)) return refuse('NOT_FOUND', 'No such protected section');
        return {
          mutate: (s) => {
            for (const b of topBlocks(s)) if (b instanceof Y.XmlElement && b.getAttribute(SECTION_ATTR) === cmd.sectionId) b.removeAttribute(SECTION_ATTR);
          },
          after: async (t, seq) => {
            await endProtectedSection(t, { id: cmd.sectionId, docId, toSeq: seq });
            return { sectionId: cmd.sectionId };
          },
        };
      }
      case 'decide': {
        if (!atLeast(role, 'editor')) return refuse('FORBIDDEN', 'Only editors can decide suggestions');
        const row = (await tx.query<{ state: string; author_id: string }>('SELECT state, author_id FROM suggestions WHERE id = $1 AND doc_id = $2', [cmd.sid, docId])).rows[0];
        if (!row) return refuse('NOT_FOUND', 'No such suggestion');
        if (row.state !== 'open') return refuse('SUGGESTION_ALREADY_DECIDED', 'This suggestion was already decided', row.state);
        let ranges: ReturnType<typeof applyDecision> = [];
        return {
          mutate: (s) => {
            ranges = applyDecision(fragmentOf(s), cmd.sid, cmd.decision);
          },
          after: async (t, seq) => {
            const state = cmd.decision === 'accept' ? 'accepted' : 'rejected';
            const won = await decideSuggestion(t, { id: cmd.sid, docId, state, decidedBy: userId, seq, now });
            if (!won.ok) throw abort(refuse('SUGGESTION_ALREADY_DECIDED', 'This suggestion was already decided', won.current));
            // Accepted text stays attributed to the person who suggested it, even characters others typed inside it.
            await upsertOverrides(t, { docId, sourceSeq: seq, overrides: ranges.map((r) => ({ client: r.client, from: r.from, to: r.to, authorId: row.author_id, at: now.getTime() })) });
            await enqueueOutbox(t, { kind: 'suggestion-decided', dedupeKey: cmd.sid, payload: { docId, sid: cmd.sid, decision: cmd.decision, authorId: row.author_id, decidedBy: userId }, runAfter: now, now });
            return { state };
          },
        };
      }
      case 'restore': {
        if (!atLeast(role, 'editor')) return refuse('FORBIDDEN', 'Only editors can restore a version');
        const version = await getVersion(tx, docId, cmd.versionId);
        if (!version) return refuse('NOT_FOUND', 'No such version');
        const target = await loadDocState(tx, docId, version.upToSeq);
        const log = await loadLogForAuthorship(tx, docId, version.upToSeq);
        const index = applyOverrides(
          indexLog(log.map((r) => ({ authorId: r.authorId, at: r.at.getTime(), update: r.payload }))),
          (await loadOverrides(tx, docId, version.upToSeq)).map((o) => ({ client: o.client, from: o.from, to: o.to, authorId: o.authorId, at: o.at })),
        );
        const runs = authorshipRuns(fragmentOf(target.doc), index);
        const active = new Set((await listProtections(tx, docId)).map((p) => p.id));
        return {
          mutate: (s) => {
            replaceFragment(fragmentOf(s), fragmentOf(target.doc));
            // A restored block only keeps a section id if the owner restores it and that section is still active.
            for (const b of topBlocks(s)) {
              if (!(b instanceof Y.XmlElement)) continue;
              const sid = b.getAttribute(SECTION_ATTR);
              if (sid !== undefined && (role !== 'owner' || !active.has(String(sid)))) b.removeAttribute(SECTION_ATTR);
            }
          },
          after: async (t, seq, scratch) => {
            await upsertOverrides(t, { docId, sourceSeq: seq, overrides: restoreOverrides(fragmentOf(scratch), runs) });
            const restored = await insertVersion(t, { id: randomUUID(), docId, upToSeq: seq, kind: 'restore', label: version.label ?? 'Restored version', createdBy: userId, now });
            // Threads follow their text: the version has the fragment again, so re-create each anchor there.
            const all = await listThreadsWithComments(t, docId);
            for (const th of all) {
              const loc = locate(target.doc, fragmentOf(target.doc), { start: th.anchorStart, end: th.anchorEnd });
              const fresh = loc ? anchorAt(fragmentOf(scratch), loc) : undefined;
              if (fresh) await reattachThread(t, { id: th.id, docId, anchorStart: fresh.start, anchorEnd: fresh.end });
            }
            return { versionId: restored.id };
          },
        };
      }
    }
  };

  const attempt = async (tx: Queryable, host: Host, userId: string, cmd: Command): Promise<{ result: CommandResult; committed?: Committed; update?: Uint8Array }> => {
    const now = d.clock.now();
    const lease = await lockLease(tx, host.docId);
    if (!lease || lease.epoch !== host.epoch || lease.holder === null) throw new Error(LEASE_LOST);
    const access = await loadAccessForWrite(tx, host.docId, userId);
    if (!access?.role || access.trashed) return { result: refuse('NOT_FOUND', 'Page not found') };

    const plan = await prepare(tx, host, access.role, userId, cmd, now);
    if ('ok' in plan) return { result: plan };

    const yjsClientId = await registerClient(tx, { docId: host.docId, userId, tabId: commandTabId(userId), now });
    const scratch = cloneDoc(host.doc);
    scratch.clientID = yjsClientId;
    const update = captureUpdate(scratch, () => plan.mutate(scratch));
    if (!update) {
      const data = await plan.after(tx, host.headSeq, scratch);
      return { result: { ok: true, seq: host.headSeq, ...(data ? { data } : {}) } };
    }

    const verdict = validateUpdate({
      base: host.doc,
      update,
      sender: { userId, role: access.role, allowedClientIds: new Set([yjsClientId]) },
      directEditBanned: false, // owners and editors may always apply their own decisions; section protection still applies
      protections: await loadProtections(tx, host.docId),
      maxUpdateBytes: d.maxUpdateBytes,
      maxStructs: d.maxStructs,
    });
    if (!verdict.ok) return { result: refuse(verdict.error.code, verdict.error.message) };

    const written = await appendUpdate(tx, {
      docId: host.docId, me: lease.holder, epoch: host.epoch, clientId: commandTabId(userId), clientUpdateId: randomUUID(), authorId: userId,
      yjsClientId, aclVersion: access.aclVersion, kind: 'server', payload: update, now,
    });
    if (!written.ok) throw new Error(LEASE_LOST);
    const data = await plan.after(tx, written.seq, scratch);
    await notifyCommitted(tx, host.docId, written.seq);
    return {
      result: { ok: true, seq: written.seq, ...(data ? { data } : {}) },
      committed: { docId: host.docId, seq: written.seq, kind: 'server', update, authorId: userId, aclVersion: access.aclVersion, epoch: host.epoch },
      update,
    };
  };

  const withTx = async (host: Host, userId: string, cmd: Command) => {
    const client: PoolClient = await d.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await attempt(fromPg(client), host, userId, cmd);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  };

  /** Runs a command on the owner copy, serialised with every client write to the same document. */
  const execute = (host: Host, userId: string, cmd: Command): Promise<CommandResult> =>
    d.manager.run(host, async (): Promise<CommandResult> => {
      if (!d.manager.valid(host)) return refuse('LEASE_LOST', 'The document is changing owner; try again');
      try {
        const out = await withTx(host, userId, cmd);
        if (out.committed && out.update) {
          Y.applyUpdate(host.doc, out.update, 'commit');
          host.headSeq = Math.max(host.headSeq, out.committed.seq);
          d.emit(out.committed);
          if (cmd.type === 'restore' || hasDeletions(Y.decodeUpdate, out.update)) {
            await reconcileThreads(d.pool, host, out.committed.seq);
            d.threadsChanged(host.docId);
          }
        }
        return out.result;
      } catch (e) {
        const stopped = abortedResult(e);
        if (stopped) return stopped;
        if (leaseLost(e)) {
          d.manager.drop(host, 'lease lost during a command');
          return refuse('LEASE_LOST', 'The document is changing owner; try again');
        }
        return refuse('INTERNAL', 'Something went wrong on our side');
      }
    });

  return { execute };
};

export type CommandEngine = ReturnType<typeof createCommandEngine>;
