import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { useDb, mkUser, mkWorld, mkPage } from '../../../../infra/db/test/helpers';
import { setAccess } from '@docs/db/sql/acl';
import { insertComment, insertThread } from '@docs/db/sql/collab';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { insertNotification } from '@docs/db/sql/notifications';
import { element, textNode, appendBlock, requireBlock } from '@docs/shared/doc/build';
import { loadTestkitEnv } from '@docs/testkit/env';
import { mailTo, waitForMail } from '@docs/testkit/mailpit';
import { makeDeps, manualClock, runJobs, T0, createWriter } from './helpers';

const db = useDb();
const MAIL = loadTestkitEnv().MAILPIT_API_URL;
const SEC = 1000;
const MIN = 60 * SEC;
const at = (ms: number) => new Date(T0.getTime() + ms);

const emailOf = async (id: string) => (await db.q.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [id])).rows[0]?.email ?? '';
const count = async (recipient: string, kind?: string) => (await db.q.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE recipient_id = $1 AND ($2::text IS NULL OR kind = $2)", [recipient, kind ?? null])).rows[0]?.n ?? 0;
const queueMention = (docId: string, mentionId: string, recipientId: string, authorId: string, runAfter: Date) =>
  enqueueOutbox(db.q, { kind: 'mention-notify', dedupeKey: `${docId}:${mentionId}:${recipientId}`, payload: { docId, mentionId, recipientId, authorId }, runAfter, now: T0 });

const withMention = async () => {
  const w = await mkWorld(db.q);
  const rae = await mkUser(db.q, 'rae');
  await setAccess(db.q, { pageId: w.pageId, userId: rae, role: 'viewer', grantedBy: w.userId, now: T0 });
  const clock = manualClock();
  const writer = await createWriter(db.pool, clock, w.pageId);
  await writer.write(w.userId, () => appendBlock(writer.doc, element('paragraph', { bid: 'p' }, [textNode('hi '), element('mention', { mid: 'm1', userId: rae, label: 'Rae' })])));
  return { w, rae, clock, writer, d: makeDeps(db.pool, clock) };
};

describe('mention notifications', () => {
  it('nothing before 30 seconds, one notification at 30 seconds, and a replay creates no second one', async () => {
    const { w, rae, clock, d } = await withMention();
    await queueMention(w.pageId, 'm1', rae, w.userId, at(30 * SEC));
    clock.set(30 * SEC - 1);
    await runJobs(d);
    expect(await count(rae)).toBe(0);
    clock.set(30 * SEC);
    await runJobs(d);
    expect(await count(rae, 'mention')).toBe(1);
    await db.q.query("DELETE FROM outbox WHERE kind = 'mention-notify' AND state = 'done'"); // the same mention is queued again (a replayed update, a re-enqueue after Redis loss)
    await queueMention(w.pageId, 'm1', rae, w.userId, at(31 * SEC));
    clock.set(31 * SEC);
    await runJobs(d);
    expect(await count(rae, 'mention')).toBe(1);
  });

  it('a mention deleted within the 30 seconds sends nothing', async () => {
    const { w, rae, clock, writer, d } = await withMention();
    await queueMention(w.pageId, 'm1', rae, w.userId, at(30 * SEC));
    clock.set(10 * SEC);
    await writer.write(w.userId, () => requireBlock(writer.doc, 'p').delete(1, 1));
    clock.set(30 * SEC);
    await runJobs(d);
    expect(await count(rae)).toBe(0);
  });

  it('a person who lost access in the meantime is not notified', async () => {
    const { w, rae, clock, d } = await withMention();
    await queueMention(w.pageId, 'm1', rae, w.userId, at(30 * SEC));
    await setAccess(db.q, { pageId: w.pageId, userId: rae, role: null, grantedBy: w.userId, now: T0 });
    clock.set(30 * SEC);
    await runJobs(d);
    expect(await count(rae)).toBe(0);
  });

  it('three workers draining the same queue at once create exactly one notification per mention', async () => {
    const { w, clock, writer } = await withMention();
    const people: string[] = [];
    for (let i = 0; i < 6; i++) {
      const u = await mkUser(db.q, `p${i}`);
      await setAccess(db.q, { pageId: w.pageId, userId: u, role: 'viewer', grantedBy: w.userId, now: T0 });
      people.push(u);
      await writer.write(w.userId, () => requireBlock(writer.doc, 'p').insert(requireBlock(writer.doc, 'p').length, [element('mention', { mid: `mm${i}`, userId: u, label: `P${i}` })]));
      await queueMention(w.pageId, `mm${i}`, u, w.userId, at(30 * SEC));
    }
    clock.set(30 * SEC);
    const workers = [0, 1, 2].map(() => makeDeps(db.pool, clock));
    await Promise.all(workers.map((d) => runJobs(d)));
    for (const u of people) expect(await count(u, 'mention')).toBe(1);
    const failed = await db.q.query("SELECT 1 FROM outbox WHERE state = 'failed'");
    expect(failed.rowCount).toBe(0);
  });
});

describe('comment and suggestion notifications', () => {
  it('replies go to the people in the thread, once each, and never to the author or to someone who cannot read the page', async () => {
    const w = await mkWorld(db.q);
    const [ann, bob, outsider] = await Promise.all([mkUser(db.q, 'ann'), mkUser(db.q, 'bob'), mkUser(db.q, 'out')]);
    for (const u of [ann, bob]) await setAccess(db.q, { pageId: w.pageId, userId: u, role: 'commenter', grantedBy: w.userId, now: T0 });
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const commentId = randomUUID();
    const payload = { docId: w.pageId, threadId: randomUUID(), commentId, kind: 'reply', authorId: bob, recipients: [ann, bob, outsider], mentioned: [] };
    await enqueueOutbox(db.q, { kind: 'comment-notify', dedupeKey: `reply:${commentId}`, payload, runAfter: T0, now: T0 });
    await runJobs(d);
    expect(await count(ann, 'reply')).toBe(1);
    expect([await count(bob), await count(outsider)]).toEqual([0, 0]);
    await db.q.query("DELETE FROM outbox WHERE kind = 'comment-notify'");
    await enqueueOutbox(db.q, { kind: 'comment-notify', dedupeKey: `reply:${commentId}`, payload, runAfter: T0, now: T0 }); // replay
    await runJobs(d);
    expect(await count(ann, 'reply')).toBe(1);
  });

  it('a mention in a comment waits its 30 seconds, and is dropped if the comment is gone or no longer names the person by then', async () => {
    const w = await mkWorld(db.q);
    const [kept, removed, gone] = await Promise.all([mkUser(db.q, 'kept'), mkUser(db.q, 'removed'), mkUser(db.q, 'gone')]);
    for (const u of [kept, removed, gone]) await setAccess(db.q, { pageId: w.pageId, userId: u, role: 'commenter', grantedBy: w.userId, now: T0 });
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const threadId = randomUUID();
    await insertThread(db.q, { id: threadId, docId: w.pageId, anchorStart: new Uint8Array([0]), anchorEnd: new Uint8Array([0]), quote: 'q', createdBy: w.userId, now: T0 });
    const comment = async (recipient: string): Promise<string> => {
      const id = randomUUID();
      await insertComment(db.q, { id, threadId, authorId: w.userId, body: `hi @{${recipient}}`, now: T0 });
      await enqueueOutbox(db.q, { kind: 'comment-notify', dedupeKey: `mention:${id}`, payload: { docId: w.pageId, threadId, commentId: id, kind: 'mention', recipients: [recipient], authorId: w.userId }, runAfter: at(30 * SEC), now: T0 });
      return id;
    };
    await comment(kept);
    const edited = await comment(removed);
    const deleted = await comment(gone);
    clock.set(30 * SEC - 1);
    await runJobs(d);
    expect(await count(kept)).toBe(0);
    await db.q.query("UPDATE comments SET body = 'never mind' WHERE id = $1", [edited]);
    await db.q.query('DELETE FROM comments WHERE id = $1', [deleted]);
    clock.set(30 * SEC);
    await runJobs(d);
    expect([await count(kept, 'mention'), await count(removed), await count(gone)]).toEqual([1, 0, 0]);
  });

  it('a suggestion author hears how it was decided (but not about their own decision)', async () => {
    const w = await mkWorld(db.q);
    const ed = await mkUser(db.q, 'ed');
    await setAccess(db.q, { pageId: w.pageId, userId: ed, role: 'editor', grantedBy: w.userId, now: T0 });
    const d = makeDeps(db.pool, manualClock());
    const sid = randomUUID();
    await enqueueOutbox(db.q, { kind: 'suggestion-decided', dedupeKey: sid, payload: { docId: w.pageId, sid, decision: 'accept', authorId: ed, decidedBy: w.userId }, runAfter: T0, now: T0 });
    const own = randomUUID();
    await enqueueOutbox(db.q, { kind: 'suggestion-decided', dedupeKey: own, payload: { docId: w.pageId, sid: own, decision: 'reject', authorId: w.userId, decidedBy: w.userId }, runAfter: T0, now: T0 });
    await runJobs(d);
    expect(await count(ed, 'suggestion_decided')).toBe(1);
    expect(await count(w.userId)).toBe(0);
  });
});

describe('email digest', () => {
  const notify = (recipient: string, docId: string, key: string, now: Date) => insertNotification(db.q, { recipientId: recipient, docId, kind: 'reply', dedupeKey: key, payload: {}, now });
  const queueDigest = (recipient: string, docId: string, runAfter: Date) =>
    enqueueOutbox(db.q, { kind: 'email-digest', dedupeKey: `${recipient}:${docId}`, payload: { recipientId: recipient, docId }, runAfter, now: T0 });
  const setup = async () => {
    const w = await mkWorld(db.q);
    const rae = await mkUser(db.q, 'rae');
    await setAccess(db.q, { pageId: w.pageId, userId: rae, role: 'viewer', grantedBy: w.userId, now: T0 });
    const clock = manualClock();
    return { w, rae, email: await emailOf(rae), clock, d: makeDeps(db.pool, clock) };
  };

  it('collects everything into one email, and sends the next one no sooner than ten minutes later', async () => {
    const { w, rae, email, clock, d } = await setup();
    for (let i = 0; i < 3; i++) await notify(rae, w.pageId, `n${i}`, T0);
    await queueDigest(rae, w.pageId, T0);
    await runJobs(d);
    const first = await waitForMail(MAIL, email, 1);
    expect(first).toHaveLength(1);
    expect(first[0]?.subject).toBe(`3 updates in "${(await db.q.query<{ title: string }>('SELECT title FROM pages WHERE id = $1', [w.pageId])).rows[0]?.title}"`);
    expect(first[0]?.text).toContain(`/pages/${w.pageId}`);

    clock.set(MIN);
    await notify(rae, w.pageId, 'n3', clock.now());
    await queueDigest(rae, w.pageId, clock.now());
    await runJobs(d);
    expect(await mailTo(MAIL, email)).toHaveLength(1); // too soon: held back
    clock.set(10 * MIN - 1);
    await runJobs(d);
    expect(await mailTo(MAIL, email)).toHaveLength(1);
    clock.set(10 * MIN);
    await db.q.query("UPDATE outbox SET run_after = $1 WHERE kind = 'email-digest' AND state = 'pending'", [at(10 * MIN)]);
    await runJobs(d);
    const all = await waitForMail(MAIL, email, 2);
    expect(all).toHaveLength(2);
    expect(all.map((m) => m.subject).sort()[0]).toMatch(/1 update/);
  });

  it('three workers racing to send the same digest send one email', async () => {
    const { w, rae, email, clock } = await setup();
    await notify(rae, w.pageId, 'a', T0);
    await queueDigest(rae, w.pageId, T0);
    const workers = [0, 1, 2].map(() => makeDeps(db.pool, clock));
    await Promise.all(workers.map((d) => runJobs(d)));
    await waitForMail(MAIL, email, 1);
    expect(await mailTo(MAIL, email)).toHaveLength(1);
    const digests = await db.q.query("SELECT 1 FROM email_digests WHERE recipient_id = $1 AND doc_id = $2", [rae, w.pageId]);
    expect(digests.rowCount).toBe(1);
  });

  it('a person who lost access to the page gets no email about it', async () => {
    const { w, rae, email, d } = await setup();
    await notify(rae, w.pageId, 'a', T0);
    await queueDigest(rae, w.pageId, T0);
    await setAccess(db.q, { pageId: w.pageId, userId: rae, role: null, grantedBy: w.userId, now: T0 });
    await runJobs(d);
    expect(await mailTo(MAIL, email)).toHaveLength(0);
  });

  it('one person gets at most a few digests an hour over all pages; the rest wait and are not lost', async () => {
    const { w, rae, email, clock, d } = await setup();
    const pages = [w.pageId];
    for (let i = 0; i < 4; i++) {
      const p = await mkPage(db.q, w.teamId, w.userId);
      await setAccess(db.q, { pageId: p, userId: rae, role: 'viewer', grantedBy: w.userId, now: T0 });
      pages.push(p);
    }
    for (const [i, p] of pages.entries()) {
      await notify(rae, p, `cap${i}`, T0);
      await queueDigest(rae, p, T0);
    }
    await runJobs(d);
    expect(await waitForMail(MAIL, email, 3)).toHaveLength(3); // the cap in the test helpers
    expect(await mailTo(MAIL, email)).toHaveLength(3);
    clock.set(60 * MIN);
    await db.q.query("UPDATE outbox SET run_after = $1 WHERE kind = 'email-digest' AND state = 'pending'", [at(60 * MIN)]);
    await runJobs(d);
    expect(await waitForMail(MAIL, email, 5)).toHaveLength(5);
  });

  it('digests for different documents are separate emails', async () => {
    const { w, rae, email, d } = await setup();
    const other = await mkPage(db.q, w.teamId, w.userId);
    await setAccess(db.q, { pageId: other, userId: rae, role: 'viewer', grantedBy: w.userId, now: T0 });
    await notify(rae, w.pageId, 'a', T0);
    await notify(rae, other, 'b', T0);
    await queueDigest(rae, w.pageId, T0);
    await queueDigest(rae, other, T0);
    await runJobs(d);
    expect(await waitForMail(MAIL, email, 2)).toHaveLength(2);
  });
});

describe('transactional emails', () => {
  it('sends the confirmation link for a new address, and only a notice (no link that signs in) for a taken one', async () => {
    const d = makeDeps(db.pool, manualClock());
    const [fresh, taken] = [`fresh-${randomUUID().slice(0, 8)}@example.test`, `taken-${randomUUID().slice(0, 8)}@example.test`];
    const token = 'v'.repeat(43);
    await enqueueOutbox(db.q, { kind: 'verify-email', dedupeKey: randomUUID(), payload: { email: fresh, token }, runAfter: T0, now: T0 });
    await enqueueOutbox(db.q, { kind: 'verify-email', dedupeKey: randomUUID(), payload: { email: taken, token: null }, runAfter: T0, now: T0 });
    await runJobs(d);
    expect((await waitForMail(MAIL, fresh, 1))[0]?.text).toContain(`http://localhost:8080/verify-email?token=${token}`);
    const notice = (await waitForMail(MAIL, taken, 1))[0];
    expect(notice?.text).toMatch(/already have an account/);
    expect(notice?.text).not.toContain('token=');
  });

  it('sends the password-reset and invitation links', async () => {
    const w = await mkWorld(db.q);
    const user = await mkUser(db.q, 'resetme');
    const email = await emailOf(user);
    const d = makeDeps(db.pool, manualClock());
    const token = 'r'.repeat(43);
    await enqueueOutbox(db.q, { kind: 'password-reset-email', dedupeKey: randomUUID(), payload: { userId: user, token }, runAfter: T0, now: T0 });
    const invitee = `invitee-${randomUUID().slice(0, 8)}@example.test`;
    await enqueueOutbox(db.q, { kind: 'invitation-email', dedupeKey: randomUUID(), payload: { invitationId: randomUUID(), email: invitee, teamId: w.teamId, token: 'i'.repeat(43), invitedBy: w.userId }, runAfter: T0, now: T0 });
    await runJobs(d);
    expect((await waitForMail(MAIL, email, 1))[0]?.text).toContain(`/reset-password?token=${token}`);
    expect((await waitForMail(MAIL, invitee, 1))[0]?.text).toContain('/invitations/accept?token=');
  });
});

