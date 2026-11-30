import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { waitFor } from '@docs/testkit/wait';
import { fromPg, withTransaction } from '../../src/queryable';
import { loadAccessForWrite, setAccess } from '../../src/sql/acl';
import { claimOutbox, enqueueOutbox, listFailedOutbox, markOutboxDone, markOutboxFailure, retryFailedOutbox } from '../../src/sql/outbox';
import { movePage } from '../../src/sql/pages';
import { searchPages, upsertSearchDoc } from '../../src/sql/search';
import { decideSuggestion, insertSuggestion } from '../../src/sql/suggestions';
import { mkPage, mkUser, mkWorld, useDb } from '../helpers';

const db = useDb();
const T0 = new Date('2026-01-01T00:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

describe('suggestion decision', () => {
  const setup = async () => {
    const w = await mkWorld(db.q);
    const id = randomUUID();
    await insertSuggestion(db.q, { id, docId: w.pageId, authorId: w.userId, createdSeq: 1, now: T0 });
    return { w, id };
  };

  it('of 20 simultaneous accepts and rejects exactly one wins and the losers see the same result', async () => {
    for (let i = 0; i < db.ctx.stressIterations; i++) {
      const { w, id } = await setup();
      const res = await Promise.all(
        Array.from({ length: 20 }, (_, n) =>
          decideSuggestion(db.q, { id, docId: w.pageId, state: n % 2 ? 'accepted' : 'rejected', decidedBy: w.userId, seq: 2, now: T0 }),
        ),
      );
      const winners = res.filter((r) => r.ok);
      expect(winners).toHaveLength(1);
      const final = (await db.q.query<{ state: string }>('SELECT state FROM suggestions WHERE id = $1', [id])).rows[0]?.state;
      for (const r of res) if (!r.ok) expect(r.current).toBe(final);
    }
  });

  it('a decision for the wrong document or an unknown suggestion changes nothing', async () => {
    const { id } = await setup();
    const other = await mkWorld(db.q);
    const r = await decideSuggestion(db.q, { id, docId: other.pageId, state: 'accepted', decidedBy: other.userId, seq: 2, now: T0 });
    expect(r).toEqual({ ok: false, current: 'missing' });
    expect((await db.q.query<{ state: string }>('SELECT state FROM suggestions WHERE id = $1', [id])).rows[0]?.state).toBe('open');
  });

  it('inserting the same suggestion twice is harmless, and an inconsistent state is refused by the schema', async () => {
    const { w, id } = await setup();
    expect(await insertSuggestion(db.q, { id, docId: w.pageId, authorId: w.userId, createdSeq: 1, now: T0 })).toBe(false);
    await expect(db.q.query("UPDATE suggestions SET state = 'accepted' WHERE id = $1", [id])).rejects.toThrow(/decided_consistent/);
  });
});

describe('ACL and revocation locking', () => {
  it('resolves owner, shared and missing roles and bumps the version on each change', async () => {
    const w = await mkWorld(db.q);
    const bob = await mkUser(db.q, 'bob');
    expect((await loadAccessForWrite(db.q, w.pageId, w.userId))?.role).toBe('owner');
    expect((await loadAccessForWrite(db.q, w.pageId, bob))?.role).toBeUndefined();
    expect(await setAccess(db.q, { pageId: w.pageId, userId: bob, role: 'editor', grantedBy: w.userId, now: T0 })).toBe(1);
    expect((await loadAccessForWrite(db.q, w.pageId, bob))?.role).toBe('editor');
    expect(await setAccess(db.q, { pageId: w.pageId, userId: bob, role: null, grantedBy: w.userId, now: T0 })).toBe(2);
    const after = await loadAccessForWrite(db.q, w.pageId, bob);
    expect([after?.role, after?.aclVersion]).toEqual([undefined, 2]);
    const log = await db.q.query('SELECT 1 FROM page_access_log WHERE page_id = $1', [w.pageId]);
    expect(log.rowCount).toBe(2);
  });

  it('a revocation waits for an in-flight write transaction, so the write is applied for everyone or no one', async () => {
    const w = await mkWorld(db.q);
    const bob = await mkUser(db.q, 'bob');
    await setAccess(db.q, { pageId: w.pageId, userId: bob, role: 'editor', grantedBy: w.userId, now: T0 });

    const writer = await db.pool.connect();
    await writer.query('BEGIN');
    const seen = await loadAccessForWrite(fromPg(writer), w.pageId, bob);
    expect(seen?.role).toBe('editor');

    let revoked = false;
    const revoke = withTransaction(db.pool, (q) => setAccess(q, { pageId: w.pageId, userId: bob, role: null, grantedBy: w.userId, now: T0 })).then(() => {
      revoked = true;
    });
    await waitFor(async () => (await db.q.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount > 0, { what: 'revocation to block on the writer' });
    expect(revoked).toBe(false);

    await writer.query('COMMIT');
    writer.release();
    await revoke;
    expect((await loadAccessForWrite(db.q, w.pageId, bob))?.role).toBeUndefined();
  });

  it('a write that waits for a revocation to commit sees the new role, not the one from before it started (no stale snapshot)', async () => {
    const w = await mkWorld(db.q);
    const bob = await mkUser(db.q, 'bob');
    await setAccess(db.q, { pageId: w.pageId, userId: bob, role: 'editor', grantedBy: w.userId, now: T0 });

    const revoker = await db.pool.connect();
    await revoker.query('BEGIN');
    await setAccess(fromPg(revoker), { pageId: w.pageId, userId: bob, role: null, grantedBy: w.userId, now: T0 }); // holds the page lock, not yet committed

    let answer: Awaited<ReturnType<typeof loadAccessForWrite>> | undefined;
    const writer = withTransaction(db.pool, async (q) => {
      answer = await loadAccessForWrite(q, w.pageId, bob); // starts while the revocation is pending, so it blocks on the lock
    });
    await waitFor(async () => (await db.q.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount > 0, { what: 'the write to block on the revocation' });
    await revoker.query('COMMIT');
    revoker.release();
    await writer;

    expect(answer?.role).toBeUndefined(); // revoked
    expect(answer?.aclVersion).toBe(2);
  });

  it('refuses unknown roles at the schema level', async () => {
    const w = await mkWorld(db.q);
    const bob = await mkUser(db.q, 'bob');
    await expect(db.q.query("INSERT INTO page_access (page_id, user_id, role, granted_by, created_at) VALUES ($1, $2, 'admin', $3, now())", [w.pageId, bob, w.userId])).rejects.toThrow(/role/);
  });
});

describe('outbox', () => {
  const kind = () => `k-${randomUUID().slice(0, 8)}`;

  it('keeps one pending row per (kind, key) but allows a new one after it is done', async () => {
    const k = kind();
    const job = { kind: k, dedupeKey: 'a', payload: {}, runAfter: T0, now: T0 };
    expect(await enqueueOutbox(db.q, job)).toBe(true);
    expect(await enqueueOutbox(db.q, job)).toBe(false);
    const [claimed] = await claimOutbox(db.q, { now: T0, batch: 100, visibilityMs: 1000 }).then((r) => r.filter((x) => x.kind === k));
    expect(claimed).toBeDefined();
    await markOutboxDone(db.q, claimed?.id ?? 0);
    expect(await enqueueOutbox(db.q, job)).toBe(true);
  });

  it('five workers claiming at once never receive the same row', async () => {
    const k = kind();
    for (let i = 0; i < 40; i++) await enqueueOutbox(db.q, { kind: k, dedupeKey: String(i), payload: { i }, runAfter: T0, now: T0 });
    const claims = await Promise.all(Array.from({ length: 5 }, () => claimOutbox(db.q, { now: T0, batch: 100, visibilityMs: 10_000 })));
    const mine = claims.flat().filter((j) => j.kind === k).map((j) => j.id);
    expect(mine).toHaveLength(40);
    expect(new Set(mine).size).toBe(40);
  });

  it('does not run a job before run_after, and re-offers a claim whose worker vanished', async () => {
    const k = kind();
    await enqueueOutbox(db.q, { kind: k, dedupeKey: 'x', payload: {}, runAfter: at(30_000), now: T0 });
    const mine = (now: Date) => claimOutbox(db.q, { now, batch: 100, visibilityMs: 5000 }).then((r) => r.filter((x) => x.kind === k));
    expect(await mine(at(29_999))).toHaveLength(0);
    expect(await mine(at(30_000))).toHaveLength(1);
    expect(await mine(at(34_000))).toHaveLength(0); // claimed, still invisible
    const again = await mine(at(36_000)); // the claimant never finished (e.g. Redis was flushed)
    expect(again).toHaveLength(1);
    expect(again[0]?.attempts).toBe(2);
  });

  it('turns repeated failures into a failed row an admin can list and retry', async () => {
    const k = kind();
    await enqueueOutbox(db.q, { kind: k, dedupeKey: 'f', payload: {}, runAfter: T0, now: T0 });
    let id = 0;
    for (let i = 1; i <= 3; i++) {
      const [job] = (await claimOutbox(db.q, { now: at(i * 1000), batch: 100, visibilityMs: 10 })).filter((x) => x.kind === k);
      id = job?.id ?? 0;
      const out = await markOutboxFailure(db.q, { id, error: 'boom', maxAttempts: 3, retryAt: at(i * 1000) });
      expect(out).toBe(i < 3 ? 'retry' : 'failed');
    }
    expect((await listFailedOutbox(db.q)).some((r) => r.id === id && r.last_error === 'boom')).toBe(true);
    expect(await retryFailedOutbox(db.q, id, at(9000))).toBe(true);
    expect(await retryFailedOutbox(db.q, id, at(9000))).toBe(false);
    expect((await claimOutbox(db.q, { now: at(9000), batch: 100, visibilityMs: 10 })).some((j) => j.id === id)).toBe(true);
  });
});

describe('search', () => {
  it('returns only pages the user can read, never trashed ones, and survives hostile queries', async () => {
    const w = await mkWorld(db.q);
    const bob = await mkUser(db.q, 'bob');
    const eve = await mkUser(db.q, 'eve');
    const word = `zebra${randomUUID().slice(0, 6)}`;
    const shared = await mkPage(db.q, w.teamId, w.userId);
    const trashed = await mkPage(db.q, w.teamId, w.userId);
    for (const [id, title] of [[w.pageId, 'private'], [shared, 'shared'], [trashed, 'trashed']] as const) {
      await upsertSearchDoc(db.q, { docId: id, teamId: w.teamId, title, bodyText: `the ${word} runs`, indexedSeq: 1 });
    }
    await setAccess(db.q, { pageId: shared, userId: bob, role: 'viewer', grantedBy: w.userId, now: T0 });
    await db.q.query('UPDATE pages SET trashed_at = now(), trashed_root_id = id WHERE id = $1', [trashed]);

    const ids = async (userId: string, query: string) => (await searchPages(db.q, { userId, query, limit: 10, offset: 0 })).map((h) => h.docId).sort();
    expect(await ids(w.userId, word)).toEqual([w.pageId, shared].sort());
    expect(await ids(bob, word)).toEqual([shared]);
    expect(await ids(eve, word)).toEqual([]);

    for (const evil of ["'; DROP TABLE search_docs; --", 'a & | ! :*', '"unterminated', '\\', '<->', '((((', ' ']) {
      await expect(searchPages(db.q, { userId: w.userId, query: evil, limit: 5, offset: 0 })).resolves.toBeDefined();
    }
    await expect(db.q.query('SELECT count(*) FROM search_docs')).resolves.toBeDefined();
  });

  it('an older index run cannot overwrite a newer one', async () => {
    const w = await mkWorld(db.q);
    await upsertSearchDoc(db.q, { docId: w.pageId, teamId: w.teamId, title: 't', bodyText: 'newer', indexedSeq: 5 });
    await upsertSearchDoc(db.q, { docId: w.pageId, teamId: w.teamId, title: 't', bodyText: 'older', indexedSeq: 3 });
    expect((await db.q.query<{ body_text: string }>('SELECT body_text FROM search_docs WHERE doc_id = $1', [w.pageId])).rows[0]?.body_text).toBe('newer');
  });
});

describe('page tree', () => {
  const move = (pageId: string, newParentId: string | null) => withTransaction(db.pool, (q) => movePage(q, { pageId, newParentId, position: 0 }));

  it('refuses cycles, self-parenting and cross-team moves', async () => {
    const w = await mkWorld(db.q);
    const child = await mkPage(db.q, w.teamId, w.userId, w.pageId);
    const grandchild = await mkPage(db.q, w.teamId, w.userId, child);
    expect(await move(w.pageId, grandchild)).toEqual({ ok: false, reason: 'CYCLE' });
    expect(await move(w.pageId, w.pageId)).toEqual({ ok: false, reason: 'CYCLE' });
    const other = await mkWorld(db.q);
    expect(await move(child, other.pageId)).toEqual({ ok: false, reason: 'CROSS_TEAM' });
    expect(await move(grandchild, w.pageId)).toEqual({ ok: true });
    await expect(db.q.query('UPDATE pages SET parent_id = id WHERE id = $1', [child])).rejects.toThrow(/not_own_parent/);
  });

  it('two opposite moves at once can never form a cycle together', async () => {
    for (let i = 0; i < db.ctx.stressIterations * 3; i++) {
      const w = await mkWorld(db.q);
      const b = await mkPage(db.q, w.teamId, w.userId);
      const [r1, r2] = await Promise.all([move(w.pageId, b), move(b, w.pageId)]);
      expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1);
    }
  });
});

describe('schema constraints', () => {
  it('rejects bad states, upper-case emails and duplicate mention notifications', async () => {
    const w = await mkWorld(db.q);
    await expect(db.q.query("INSERT INTO outbox (kind, dedupe_key, payload, state, run_after, attempts, created_at) VALUES ('k','d','{}','weird', now(), 0, now())")).rejects.toThrow(/outbox_state/);
    await expect(db.q.query("INSERT INTO users (email, name, password_hash, created_at) VALUES ('Mixed@Example.test', 'n', 'x', now())")).rejects.toThrow(/email_lower/);
    const bob = await mkUser(db.q, 'bob');
    const note = (key: string) => db.q.query("INSERT INTO notifications (recipient_id, doc_id, kind, mention_id, dedupe_key, payload, created_at) VALUES ($1, $2, 'mention', 'm1', $3, '{}', now())", [bob, w.pageId, key]);
    await note('k1');
    await expect(note('k2')).rejects.toThrow(/one_per_mention/); // same (doc, mention, recipient) under another key
    await expect(note('k1')).rejects.toThrow(); // same dedupe key
  });

  it('deleting a page removes its whole history, comments and index rows', async () => {
    const w = await mkWorld(db.q);
    await upsertSearchDoc(db.q, { docId: w.pageId, teamId: w.teamId, title: 't', bodyText: 'b', indexedSeq: 1 });
    await db.q.query("INSERT INTO comment_threads (id, doc_id, state, anchor_start, anchor_end, quote, created_by, created_at) VALUES ($1, $2, 'open', $3, $3, 'q', $4, now())", [randomUUID(), w.pageId, Buffer.from([1]), w.userId]);
    await db.q.query('DELETE FROM pages WHERE id = $1', [w.pageId]);
    for (const t of ['search_docs', 'comment_threads', 'doc_updates']) {
      expect((await db.q.query(`SELECT 1 FROM ${t} WHERE doc_id = $1`, [w.pageId])).rowCount).toBe(0);
    }
  });

  it('an invitation per email is unique among open ones, case-insensitively', async () => {
    const w = await mkWorld(db.q);
    const inv = (email: string) => db.q.query("INSERT INTO invitations (team_id, email, token_hash, invited_by, expires_at, created_at) VALUES ($1, $2, $3, $4, now(), now())", [w.teamId, email, randomUUID(), w.userId]);
    await inv('a@example.test');
    await expect(inv('A@Example.test')).rejects.toThrow(/open_per_email/);
  });
});
