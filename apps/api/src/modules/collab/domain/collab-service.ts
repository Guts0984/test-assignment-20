import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { fromPg, withTransaction, type Queryable } from '@docs/db/queryable';
import {
  getThread, getVersion, insertComment, insertThread, insertVersion, listProtections, listThreadsWithComments, listVersions, loadLogForAuthorship, loadOverrides, moveThread, setSectionEditors,
} from '@docs/db/sql/collab';
import { loadDocState } from '@docs/db/sql/doc-state';
import { headSeq } from '@docs/db/sql/log';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { resolveAnchor } from '@docs/shared/anchors/anchors';
import { applyOverrides, authorshipRuns, indexLog } from '@docs/shared/authorship/authorship';
import { fragmentOf } from '@docs/shared/doc/build';
import { readBlocks } from '@docs/shared/doc/model';
import type { Command, CommandResult } from '@docs/shared/protocol/commands';
import { ok } from '@docs/shared/result/result';
import { parseCommentMentions } from '@docs/shared/mentions/parse';
import type { Role } from '@docs/shared/access/roles';
import { summarizeChanges } from '@docs/shared/versions/changes';
import type { Clock } from '../../../common/clock';
import { fail, type Outcome } from '../../../common/errors';
import type { AuthUser } from '../../../common/request';
import { requirePage } from '../../pages/domain/pages-service';
import type { Hub } from '../../sync/domain/hub';
import type { SyncService } from '../../sync/domain/sync-service';

export type CollabDeps = { readonly pool: Pool; readonly clock: Clock; readonly sync: SyncService; readonly hub: Hub; readonly mentionDelayMs: number };

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const unb64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, 'base64'));

export const createCollabService = (d: CollabDeps) => {
  const q = fromPg(d.pool);

  const namesOf = async (ids: readonly string[]): Promise<ReadonlyMap<string, string>> => {
    if (ids.length === 0) return new Map();
    const rows = await q.query<{ id: string; name: string }>('SELECT id, name FROM users WHERE id = ANY($1::uuid[])', [[...new Set(ids)]]);
    return new Map(rows.rows.map((r) => [r.id, r.name]));
  };

  /** Checks the page and the role first (so a stranger never reaches the owner copy), then runs the command there. */
  const command = async (user: AuthUser, pageId: string, min: Role, cmd: Command): Promise<Outcome<Extract<CommandResult, { ok: true }>>> => {
    const access = await requirePage(q, pageId, user, min);
    if (!access.ok) return access;
    const r = await d.sync.runCommand(user.id, pageId, cmd);
    if (r.ok) return ok(r);
    return fail(r.code, r.message, r.current ? { details: [{ field: 'state', code: r.code, message: r.current }] } : {});
  };

  // ---------- protected sections ----------

  const protect = async (user: AuthUser, pageId: string, input: { blockIds: string[]; allowedUserIds: string[] }) => {
    const r = await command(user, pageId, 'owner', { type: 'protect', ...input });
    return r.ok ? ok({ sectionId: String(r.value.data?.sectionId), seq: r.value.seq }) : r;
  };
  const unprotect = async (user: AuthUser, pageId: string, sectionId: string) => {
    const r = await command(user, pageId, 'owner', { type: 'unprotect', sectionId });
    return r.ok ? ok(null) : r;
  };
  const protections = async (user: AuthUser, pageId: string): Promise<Outcome<{ id: string; fromSeq: number; editors: string[] }[]>> => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    return ok((await listProtections(q, pageId)).map((p) => ({ id: p.id, fromSeq: p.fromSeq, editors: [...p.editors] })));
  };
  const setEditors = async (user: AuthUser, pageId: string, sectionId: string, userIds: string[]): Promise<Outcome<null>> =>
    withTransaction(d.pool, async (tx): Promise<Outcome<null>> => {
      const access = await requirePage(tx, pageId, user, 'owner');
      if (!access.ok) return access;
      if (!(await listProtections(tx, pageId)).some((p) => p.id === sectionId)) return fail('NOT_FOUND', 'No such protected section');
      const editors = await tx.query('SELECT 1 FROM page_access WHERE page_id = $1 AND role = $3 AND user_id = ANY($2::uuid[])', [pageId, userIds, 'editor']);
      if (editors.rowCount !== new Set(userIds).size) return fail('SHARE_TARGET_NOT_MEMBER', 'Only people who can edit this page can be allowed into a protected section');
      await setSectionEditors(tx, sectionId, userIds);
      return ok(null);
    });

  // ---------- suggestions ----------

  const suggestions = async (user: AuthUser, pageId: string, state?: string) => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    const rows = await q.query<{ id: string; author_id: string; name: string; state: 'open' | 'accepted' | 'rejected'; created_seq: number; decided_by: string | null; decided_at: Date | null }>(
      `SELECT s.id, s.author_id, u.name, s.state, s.created_seq, s.decided_by, s.decided_at FROM suggestions s JOIN users u ON u.id = s.author_id
        WHERE s.doc_id = $1 AND ($2::text IS NULL OR s.state = $2) ORDER BY s.created_seq`,
      [pageId, state ?? null],
    );
    return ok(rows.rows.map((r) => ({ id: r.id, authorId: r.author_id, authorName: r.name, state: r.state, createdSeq: r.created_seq, decidedBy: r.decided_by, decidedAt: r.decided_at ? r.decided_at.toISOString() : null })));
  };
  const decide = async (user: AuthUser, pageId: string, sid: string, decision: 'accept' | 'reject') => {
    const r = await command(user, pageId, 'editor', { type: 'decide', sid, decision });
    return r.ok ? ok({ state: decision === 'accept' ? ('accepted' as const) : ('rejected' as const), seq: r.value.seq }) : r;
  };

  // ---------- comments ----------

  const threadView = (t: Awaited<ReturnType<typeof listThreadsWithComments>>[number], names: ReadonlyMap<string, string>) => ({
    id: t.id, state: t.state, quote: t.quote, anchor: { start: b64(t.anchorStart), end: b64(t.anchorEnd) }, createdBy: t.createdBy, createdAt: t.createdAt.toISOString(),
    comments: t.comments.map((c) => ({ id: c.id, authorId: c.authorId, authorName: names.get(c.authorId) ?? 'Unknown', body: c.body, createdAt: c.createdAt.toISOString() })),
  });

  const threads = async (user: AuthUser, pageId: string) => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    const all = await listThreadsWithComments(q, pageId);
    const names = await namesOf(all.flatMap((t) => t.comments.map((c) => c.authorId)));
    return ok(all.map((t) => threadView(t, names)));
  };

  /** People named with @{id} who can actually read the page: they are the only ones ever notified. */
  const mentionable = async (tx: Queryable, pageId: string, body: string): Promise<string[]> => {
    const ids = parseCommentMentions(body);
    if (ids.length === 0) return [];
    const rows = await tx.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN pages p ON p.id = $1 LEFT JOIN page_access a ON a.page_id = p.id AND a.user_id = u.id WHERE u.id = ANY($2::uuid[]) AND (p.owner_id = u.id OR a.user_id IS NOT NULL)`,
      [pageId, ids],
    );
    return rows.rows.map((r) => r.id);
  };

  /** Like a mention in the text, a mention in a comment is only told about after the delay, if it is still there. Replies are told at once. */
  const queueMentions = async (tx: Queryable, p: { pageId: string; threadId: string; commentId: string; mentioned: readonly string[]; authorId: string; now: Date }): Promise<void> => {
    if (p.mentioned.length === 0) return;
    await enqueueOutbox(tx, {
      kind: 'comment-notify', dedupeKey: `mention:${p.commentId}`, payload: { docId: p.pageId, threadId: p.threadId, commentId: p.commentId, kind: 'mention', recipients: p.mentioned, authorId: p.authorId },
      runAfter: new Date(p.now.getTime() + d.mentionDelayMs), now: p.now,
    });
  };

  const createThread = async (user: AuthUser, pageId: string, input: { anchor: { start: string; end: string }; quote: string; body: string }) => {
    const access = await requirePage(q, pageId, user, 'commenter');
    if (!access.ok) return access;
    const anchor = { start: unb64(input.anchor.start), end: unb64(input.anchor.end) };
    const { doc } = await loadDocState(q, pageId);
    if (!resolveAnchor(doc, anchor)) return fail('VALIDATION_FAILED', 'That text is not in the document any more', { details: [{ field: 'anchor', code: 'VALIDATION_FAILED', message: 'Select text that still exists' }] });
    const now = d.clock.now();
    const threadId = randomUUID();
    const commentId = randomUUID();
    await withTransaction(d.pool, async (tx) => {
      await insertThread(tx, { id: threadId, docId: pageId, anchorStart: anchor.start, anchorEnd: anchor.end, quote: input.quote, createdBy: user.id, now });
      await insertComment(tx, { id: commentId, threadId, authorId: user.id, body: input.body, now });
      const mentioned = (await mentionable(tx, pageId, input.body)).filter((u) => u !== user.id);
      await queueMentions(tx, { pageId, threadId, commentId, mentioned, authorId: user.id, now });
    });
    d.hub.threadsChanged(pageId);
    const view = (await listThreadsWithComments(q, pageId)).find((t) => t.id === threadId);
    return view ? ok(threadView(view, await namesOf([user.id]))) : fail('NOT_FOUND', 'Thread not found');
  };

  const reply = async (user: AuthUser, pageId: string, threadId: string, body: string) => {
    const access = await requirePage(q, pageId, user, 'commenter');
    if (!access.ok) return access;
    const thread = await getThread(q, pageId, threadId);
    if (!thread) return fail('NOT_FOUND', 'Thread not found');
    const now = d.clock.now();
    const commentId = randomUUID();
    await withTransaction(d.pool, async (tx) => {
      await insertComment(tx, { id: commentId, threadId, authorId: user.id, body, now });
      const before = await tx.query<{ author_id: string }>('SELECT DISTINCT author_id FROM comments WHERE thread_id = $1 AND id <> $2', [threadId, commentId]);
      const participants = [...new Set([thread.createdBy, ...before.rows.map((r) => r.author_id)])].filter((u) => u !== user.id);
      const mentioned = (await mentionable(tx, pageId, body)).filter((u) => u !== user.id);
      await queueMentions(tx, { pageId, threadId, commentId, mentioned, authorId: user.id, now });
      if (participants.length > 0) {
        await enqueueOutbox(tx, { kind: 'comment-notify', dedupeKey: `reply:${commentId}`, payload: { docId: pageId, threadId, commentId, kind: 'reply', recipients: participants, authorId: user.id }, runAfter: now, now });
      }
    });
    d.hub.threadsChanged(pageId);
    return ok({ id: commentId, authorId: user.id, authorName: user.name, body, createdAt: now.toISOString() });
  };

  const setThreadState = async (user: AuthUser, pageId: string, threadId: string, to: 'resolved' | 'open') => {
    const access = await requirePage(q, pageId, user, 'commenter');
    if (!access.ok) return access;
    const thread = await getThread(q, pageId, threadId);
    if (!thread) return fail('NOT_FOUND', 'Thread not found');
    const moved = await moveThread(q, { id: threadId, docId: pageId, from: to === 'resolved' ? ['open'] : ['resolved'], to, resolvedBy: to === 'resolved' ? user.id : null });
    if (!moved) {
      const now = await getThread(q, pageId, threadId);
      return fail('CONFLICT', `The thread is ${now?.state ?? 'gone'} and cannot be ${to === 'resolved' ? 'resolved' : 'reopened'}`, { details: [{ field: 'state', code: 'CONFLICT', message: now?.state ?? 'gone' }] });
    }
    d.hub.threadsChanged(pageId);
    return ok(null);
  };

  // ---------- versions and authorship ----------

  const toVersion = (v: { id: string; upToSeq: number; kind: 'auto' | 'manual' | 'restore'; label: string | null; createdBy: string | null; createdAt: Date }) => ({
    id: v.id, upToSeq: v.upToSeq, kind: v.kind, label: v.label, createdBy: v.createdBy, createdAt: v.createdAt.toISOString(),
  });

  const versions = async (user: AuthUser, pageId: string) => {
    const access = await requirePage(q, pageId, user, 'viewer');
    return access.ok ? ok((await listVersions(q, pageId)).map(toVersion)) : access;
  };

  const createVersion = async (user: AuthUser, pageId: string, label: string | undefined) => {
    const access = await requirePage(q, pageId, user, 'editor');
    if (!access.ok) return access;
    const head = await headSeq(q, pageId);
    if (head === 0) return fail('CONFLICT', 'There is nothing to save as a version yet');
    return ok(toVersion(await insertVersion(q, { id: randomUUID(), docId: pageId, upToSeq: head, kind: 'manual', label: label ?? null, createdBy: user.id, now: d.clock.now() })));
  };

  const versionContent = async (user: AuthUser, pageId: string, versionId: string) => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    const v = await getVersion(q, pageId, versionId);
    if (!v) return fail('NOT_FOUND', 'Version not found');
    const { doc } = await loadDocState(q, pageId, v.upToSeq);
    return ok({ versionId, content: [...readBlocks(fragmentOf(doc))] as unknown[] });
  };

  const diff = async (user: AuthUser, pageId: string, fromId: string, toId: string) => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    const [a, b] = await Promise.all([getVersion(q, pageId, fromId), getVersion(q, pageId, toId)]);
    if (!a || !b) return fail('NOT_FOUND', 'Version not found');
    const [older, newer] = a.upToSeq <= b.upToSeq ? [a, b] : [b, a];
    const base = await loadDocState(q, pageId, older.upToSeq);
    const rows = await loadLogForAuthorship(q, pageId, newer.upToSeq, older.upToSeq);
    const changes = summarizeChanges(base.doc, rows.map((r) => ({ seq: r.seq, authorId: r.authorId, at: r.at.getTime(), update: r.payload })));
    const names = await namesOf(changes.map((c) => c.authorId));
    return ok(changes.map((c) => ({ seq: c.seq, authorId: c.authorId, authorName: names.get(c.authorId) ?? 'Unknown', at: new Date(c.at).toISOString(), inserted: c.inserted, deleted: c.deleted })));
  };

  /** Who wrote each fragment of the text (the current text, or a version of it), with the time. */
  const authorship = async (user: AuthUser, pageId: string, versionId?: string) => {
    const access = await requirePage(q, pageId, user, 'viewer');
    if (!access.ok) return access;
    let upTo = 2147483647;
    if (versionId) {
      const v = await getVersion(q, pageId, versionId);
      if (!v) return fail('NOT_FOUND', 'Version not found');
      upTo = v.upToSeq;
    }
    const { doc, headSeq: head } = await loadDocState(q, pageId, upTo);
    const log = await loadLogForAuthorship(q, pageId, head);
    const index = applyOverrides(
      indexLog(log.map((r) => ({ authorId: r.authorId, at: r.at.getTime(), update: r.payload }))),
      (await loadOverrides(q, pageId, head)).map((o) => ({ client: o.client, from: o.from, to: o.to, authorId: o.authorId, at: o.at })),
    );
    const runs = authorshipRuns(fragmentOf(doc), index);
    const names = await namesOf(runs.flatMap((r) => (r.authorId ? [r.authorId] : [])));
    return ok(runs.map((r) => ({ bid: r.bid ?? null, text: r.text, authorId: r.authorId ?? null, authorName: r.authorId ? (names.get(r.authorId) ?? 'Unknown') : null, at: r.at === undefined ? null : new Date(r.at).toISOString() })));
  };

  const restore = async (user: AuthUser, pageId: string, versionId: string) => {
    const r = await command(user, pageId, 'editor', { type: 'restore', versionId });
    return r.ok ? ok({ versionId: String(r.value.data?.versionId), seq: r.value.seq }) : r;
  };

  return { protect, unprotect, protections, setEditors, suggestions, decide, threads, createThread, reply, resolve: (u: AuthUser, p: string, t: string) => setThreadState(u, p, t, 'resolved'), reopen: (u: AuthUser, p: string, t: string) => setThreadState(u, p, t, 'open'), versions, createVersion, versionContent, diff, authorship, restore };
};

export type CollabService = ReturnType<typeof createCollabService>;
