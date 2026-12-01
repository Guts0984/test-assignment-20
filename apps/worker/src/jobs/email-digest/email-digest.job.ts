import { z } from 'zod';
import { withTransaction } from '@docs/db/queryable';
import { loadAccess } from '@docs/db/sql/acl';
import { finishDigest, lastDigestStart, lockDigest, lockRecipient, nextDigestSlot, startDigest, unemailedFor } from '@docs/db/sql/notifications';
import { DONE, type Deps, type Handler } from '../types';

const payload = z.object({ recipientId: z.uuid(), docId: z.uuid() });

const LINE: Record<string, (p: Record<string, unknown>) => string> = {
  mention: () => 'You were mentioned',
  reply: () => 'Someone replied to a comment you are part of',
  suggestion_decided: (p) => `Your suggestion was ${p.decision === 'accept' ? 'accepted' : 'rejected'}`,
};

/**
 * One email per person per document, and never more than one per window (10 minutes): everything that happened
 * meanwhile goes into the next one. Several workers cannot send two: the decision to send is taken under a lock
 * and recorded in a row that is unique per window.
 */
export const createEmailDigestHandler = (d: Deps): Handler => async (job) => {
  const { recipientId, docId } = payload.parse(job.payload);
  const now = d.clock.now();

  const plan = await withTransaction(d.pool, async (tx) => {
    await lockRecipient(tx, recipientId);
    await lockDigest(tx, recipientId, docId);
    // mentions on many pages must not flood one person: later digests wait for a free slot (nothing is dropped)
    const slot = await nextDigestSlot(tx, recipientId, now, d.config.digestsPerRecipientPerHour);
    if (slot && slot.getTime() > now.getTime()) return { wait: slot } as const;
    const last = await lastDigestStart(tx, recipientId, docId);
    if (last && last.getTime() + d.config.digestWindowMs > now.getTime()) return { wait: new Date(last.getTime() + d.config.digestWindowMs) } as const;
    const access = await loadAccess(tx, docId, recipientId);
    const all = await unemailedFor(tx, recipientId, docId);
    const readable = access?.role !== undefined && !access.trashed;
    if (all.length === 0) return { none: true } as const;
    if (!readable) {
      // The person lost access: they get nothing about this page. Mark the notifications handled so they are not retried.
      await tx.query('UPDATE notifications SET emailed_at = $2 WHERE recipient_id = $1 AND doc_id = $3 AND emailed_at IS NULL', [recipientId, now, docId]);
      return { none: true } as const;
    }
    const digestId = await startDigest(tx, { recipientId, docId, windowStart: now });
    return digestId ? ({ digestId, notifications: all } as const) : ({ none: true } as const);
  });

  if ('wait' in plan) return { reschedule: plan.wait };
  if ('none' in plan) return DONE;

  const who = (await d.q.query<{ email: string; name: string; title: string }>('SELECT u.email, u.name, p.title FROM users u, pages p WHERE u.id = $1 AND p.id = $2', [recipientId, docId])).rows[0];
  if (!who) return DONE;
  const lines = plan.notifications.map((n) => `- ${(LINE[n.kind] ?? (() => 'Something happened'))(typeof n.payload === 'object' && n.payload !== null ? (n.payload as Record<string, unknown>) : {})}`);
  await d.mail.send({
    to: who.email,
    subject: `${plan.notifications.length === 1 ? '1 update' : `${plan.notifications.length} updates`} in "${who.title}"`,
    text: `Hi ${who.name},\n\n${lines.join('\n')}\n\nOpen the page: ${d.config.publicAppUrl}/pages/${docId}\n`,
  });
  // If the process dies between sending and this line, the next run sends the same notifications once more:
  // email cannot be made transactional, and a duplicate is better than a lost message.
  await finishDigest(d.q, { digestId: plan.digestId, notificationIds: plan.notifications.map((n) => n.id), now: d.clock.now() });
  return DONE;
};
