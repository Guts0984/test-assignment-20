import { z } from 'zod';
import { loadAccess } from '@docs/db/sql/acl';
import { loadDocState } from '@docs/db/sql/doc-state';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { insertNotification, type NotificationKind } from '@docs/db/sql/notifications';
import { fragmentOf } from '@docs/shared/doc/build';
import { parseCommentMentions } from '@docs/shared/mentions/parse';
import { mentionsOfFragment } from '@docs/shared/mentions/from-model';
import { DONE, type Deps, type Handler } from '../types';

/** A notification means an email is due: one digest job per (person, document), however many notifications arrive. */
const queueDigest = (d: Deps, recipientId: string, docId: string) =>
  enqueueOutbox(d.q, { kind: 'email-digest', dedupeKey: `${recipientId}:${docId}`, payload: { recipientId, docId }, runAfter: d.clock.now(), now: d.clock.now() });

/** The person still has to be able to read the page at the moment we would tell them about it. */
const mayRead = async (d: Deps, docId: string, userId: string): Promise<boolean> => {
  const a = await loadAccess(d.q, docId, userId);
  return a?.role !== undefined && !a.trashed;
};

const mentionPayload = z.object({ docId: z.uuid(), mentionId: z.string(), recipientId: z.uuid(), authorId: z.uuid() });

/**
 * Runs 30 seconds after someone typed a mention. It only notifies if the mention is still in the text and the
 * person can still read the page: a mention deleted within the window, or a person removed meanwhile, sends nothing.
 */
export const createMentionHandler = (d: Deps): Handler => async (job) => {
  const p = mentionPayload.parse(job.payload);
  const { doc } = await loadDocState(d.q, p.docId);
  const stillThere = mentionsOfFragment(fragmentOf(doc)).some((m) => m.mentionId === p.mentionId && m.userId === p.recipientId);
  if (!stillThere || !(await mayRead(d, p.docId, p.recipientId))) return DONE;
  const created = await insertNotification(d.q, {
    recipientId: p.recipientId, docId: p.docId, kind: 'mention', mentionId: p.mentionId, dedupeKey: `mention:${p.docId}:${p.mentionId}`,
    payload: { authorId: p.authorId, mentionId: p.mentionId }, now: d.clock.now(),
  });
  if (created) await queueDigest(d, p.recipientId, p.docId);
  return DONE;
};

const commentPayload = z.object({
  docId: z.uuid(), threadId: z.uuid(), commentId: z.uuid(), kind: z.enum(['mention', 'reply']), authorId: z.uuid(),
  recipients: z.array(z.uuid()).default([]), mentioned: z.array(z.uuid()).default([]),
});

/** Replies and mentions in comments: one notification per person per comment, and only for people who can read the page. */
export const createCommentNotifyHandler = (d: Deps): Handler => async (job) => {
  const p = commentPayload.parse(job.payload);
  const targets: { id: string; kind: NotificationKind }[] = [
    ...p.mentioned.map((id) => ({ id, kind: 'mention' as const })),
    ...(p.kind === 'mention' ? p.recipients.map((id) => ({ id, kind: 'mention' as const })) : p.recipients.map((id) => ({ id, kind: 'reply' as const }))),
  ];
  // read now, not when the job was queued: the comment may have gone or no longer name the person
  const body = (await d.q.query<{ body: string }>('SELECT c.body FROM comments c JOIN comment_threads t ON t.id = c.thread_id WHERE c.id = $1 AND t.id = $2 AND t.doc_id = $3', [p.commentId, p.threadId, p.docId])).rows[0]?.body;
  const named = body === undefined ? [] : parseCommentMentions(body);
  const seen = new Set<string>();
  for (const t of targets) {
    if (seen.has(t.id) || t.id === p.authorId) continue;
    seen.add(t.id);
    if (t.kind === 'mention' && !named.includes(t.id)) continue;
    if (!(await mayRead(d, p.docId, t.id))) continue;
    const created = await insertNotification(d.q, {
      recipientId: t.id, docId: p.docId, kind: t.kind, ...(t.kind === 'mention' ? { mentionId: `comment:${p.commentId}` } : {}),
      dedupeKey: `comment:${p.commentId}:${t.id}`, payload: { authorId: p.authorId, threadId: p.threadId, commentId: p.commentId }, now: d.clock.now(),
    });
    if (created) await queueDigest(d, t.id, p.docId);
  }
  return DONE;
};

const decidedPayload = z.object({ docId: z.uuid(), sid: z.uuid(), decision: z.enum(['accept', 'reject']), authorId: z.uuid(), decidedBy: z.uuid() });

/** Tells a suggestion's author how it was decided. */
export const createSuggestionDecidedHandler = (d: Deps): Handler => async (job) => {
  const p = decidedPayload.parse(job.payload);
  if (p.authorId === p.decidedBy || !(await mayRead(d, p.docId, p.authorId))) return DONE;
  const created = await insertNotification(d.q, {
    recipientId: p.authorId, docId: p.docId, kind: 'suggestion_decided', dedupeKey: `decided:${p.sid}`,
    payload: { sid: p.sid, decision: p.decision, decidedBy: p.decidedBy }, now: d.clock.now(),
  });
  if (created) await queueDigest(d, p.authorId, p.docId);
  return DONE;
};
