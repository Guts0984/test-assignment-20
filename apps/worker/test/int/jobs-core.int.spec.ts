import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { useDb } from '../../../../infra/db/test/helpers';
import { mkPage, mkUser, mkWorld } from '../../../../infra/db/test/helpers';
import { enqueueOutbox, listFailedOutbox, retryFailedOutbox } from '@docs/db/sql/outbox';
import { loadDocState } from '@docs/db/sql/doc-state';
import { latestSnapshot, readLog } from '@docs/db/sql/log';
import { searchPages } from '@docs/db/sql/search';
import { applyOverrides, authorshipRuns, deserializeIndex, indexLog } from '@docs/shared/authorship/authorship';
import { appendBlock, block, fragmentOf, requireText } from '@docs/shared/doc/build';
import { ensureTrashPurgeScheduled } from '../../src/jobs/trash-purge/trash-purge.job';
import { makeDeps, manualClock, runJobs, T0, createWriter } from './helpers';

const db = useDb();
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const enqueue = (kind: string, payload: unknown, runAfter: Date, key: string = randomUUID()) => enqueueOutbox(db.q, { kind, dedupeKey: key, payload, runAfter, now: T0 });
const outboxRow = async (kind: string, key: string) => (await db.q.query<{ state: string; run_after: Date; attempts: number }>('SELECT state, run_after, attempts FROM outbox WHERE kind = $1 AND dedupe_key = $2 ORDER BY id DESC LIMIT 1', [kind, key])).rows[0];

describe('search index', () => {
  it('indexes what the document says, only for people who may read the page, and is safe to repeat', async () => {
    const w = await mkWorld(db.q);
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const writer = await createWriter(db.pool, clock, w.pageId);
    const word = `quokka${randomUUID().slice(0, 6)}`;
    await writer.write(w.userId, () => appendBlock(writer.doc, block('b', `the ${word} is a small marsupial`)));
    const stranger = await mkUser(db.q, 'stranger');
    await enqueue('search-index', { docId: w.pageId }, T0);
    expect(await runJobs(d)).toBeGreaterThanOrEqual(1);
    const hits = (u: string) => searchPages(db.q, { userId: u, query: word, limit: 5, offset: 0 }).then((r) => r.map((h) => h.docId));
    expect(await hits(w.userId)).toEqual([w.pageId]);
    expect(await hits(stranger)).toEqual([]);
    await enqueue('search-index', { docId: w.pageId }, T0); // the same job again changes nothing
    await runJobs(d);
    expect(await hits(w.userId)).toEqual([w.pageId]);
    await db.q.query("UPDATE pages SET trashed_at = now(), trashed_root_id = id WHERE id = $1", [w.pageId]);
    expect(await hits(w.userId)).toEqual([]); // a trashed page drops out of search
  });
});

describe('compaction', () => {
  it('a snapshot plus the updates after it equals a full replay, authorship included, and repeating it stores one snapshot', async () => {
    const w = await mkWorld(db.q);
    const bob = await mkUser(db.q, 'bob');
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const writer = await createWriter(db.pool, clock, w.pageId);
    await writer.write(w.userId, () => appendBlock(writer.doc, block('b', 'hello')));
    for (let i = 0; i < 12; i++) {
      clock.advance(1000);
      await writer.write(i % 2 ? bob : w.userId, () => requireText(writer.doc, 'b').insert(i % 2 ? 0 : requireText(writer.doc, 'b').length, String.fromCharCode(97 + i)));
    }
    await enqueue('compaction', { docId: w.pageId, upToSeq: 8 }, T0, `${w.pageId}:8`);
    await enqueue('compaction', { docId: w.pageId, upToSeq: 8 }, T0, 'again');
    await runJobs(d);
    const snaps = await db.q.query<{ n: number }>('SELECT count(*)::int AS n FROM snapshots WHERE doc_id = $1', [w.pageId]);
    expect(snaps.rows[0]?.n).toBe(1);

    const snap = await latestSnapshot(db.q, w.pageId);
    expect(snap?.upToSeq).toBe(8);
    const viaSnapshot = new Y.Doc({ gc: false });
    Y.applyUpdate(viaSnapshot, snap?.state ?? new Uint8Array());
    const tail = await readLog(db.q, w.pageId, 8);
    for (const r of tail) Y.applyUpdate(viaSnapshot, r.payload);
    const full = await loadDocState(db.q, w.pageId); // uses the snapshot too, so also compare with a replay from nothing
    const replay = new Y.Doc({ gc: false });
    for (const r of await readLog(db.q, w.pageId, 0)) Y.applyUpdate(replay, r.payload);
    expect(Buffer.from(Y.encodeStateAsUpdate(viaSnapshot)).equals(Buffer.from(Y.encodeStateAsUpdate(replay)))).toBe(true);
    expect(Buffer.from(Y.encodeStateAsUpdate(full.doc)).equals(Buffer.from(Y.encodeStateAsUpdate(replay)))).toBe(true);

    // authorship: the index stored with the snapshot, continued over the tail, equals the one from the whole log
    const rows = await readLog(db.q, w.pageId, 0);
    const fromWhole = authorshipRuns(fragmentOf(replay), indexLog(rows.map((r) => ({ authorId: r.authorId, at: r.createdAt.getTime(), update: r.payload }))));
    const stored = deserializeIndex(snap?.authorship as never);
    const fromSnapshot = authorshipRuns(
      fragmentOf(replay),
      indexLog(tail.map((r) => ({ authorId: r.authorId, at: r.createdAt.getTime(), update: r.payload })), applyOverrides(stored, [])),
    );
    expect(fromSnapshot).toEqual(fromWhole);
  });

  it('compacting while new updates keep arriving never changes what is stored in the log', async () => {
    const w = await mkWorld(db.q);
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const writer = await createWriter(db.pool, clock, w.pageId);
    await writer.write(w.userId, () => appendBlock(writer.doc, block('b', 'x')));
    for (let i = 0; i < 6; i++) await writer.write(w.userId, () => requireText(writer.doc, 'b').insert(0, 'y'));
    const before = (await readLog(db.q, w.pageId, 0)).map((r) => Buffer.from(r.payload).toString('hex'));
    await enqueue('compaction', { docId: w.pageId, upToSeq: 5 }, T0);
    const racing = (async () => {
      for (let i = 0; i < 5; i++) await writer.write(w.userId, () => requireText(writer.doc, 'b').insert(0, 'z'));
    })();
    await Promise.all([runJobs(d), racing]);
    const after = (await readLog(db.q, w.pageId, 0)).map((r) => Buffer.from(r.payload).toString('hex'));
    expect(after.slice(0, before.length)).toEqual(before); // the log is only ever appended to
    expect(after.length).toBe(before.length + 5);
  });
});

describe('automatic versions', () => {
  const setup = async () => {
    const w = await mkWorld(db.q);
    const clock = manualClock();
    return { w, clock, d: makeDeps(db.pool, clock), writer: await createWriter(db.pool, clock, w.pageId) };
  };
  const versions = async (docId: string) => (await db.q.query<{ up_to_seq: number; kind: string }>('SELECT up_to_seq, kind FROM versions WHERE doc_id = $1 ORDER BY up_to_seq', [docId])).rows;

  it('after 5 minutes of quiet, exactly at 5:00', async () => {
    const { w, clock, d, writer } = await setup();
    await writer.write(w.userId, () => appendBlock(writer.doc, block('b', 'a')));
    await enqueue('version-check', { docId: w.pageId }, at(5 * MIN), w.pageId);
    clock.set(5 * MIN - 1);
    await runJobs(d);
    expect(await versions(w.pageId)).toEqual([]);
    expect((await outboxRow('version-check', w.pageId))?.state).toBe('pending'); // waiting, not failed
    clock.set(5 * MIN);
    await db.q.query("UPDATE outbox SET run_after = $2 WHERE kind = 'version-check' AND dedupe_key = $1", [w.pageId, at(5 * MIN)]);
    await runJobs(d);
    expect(await versions(w.pageId)).toEqual([{ up_to_seq: 1, kind: 'auto' }]);
  });

  it('after 10 minutes of continuous editing even if the person never pauses for 5', async () => {
    const { w, clock, d, writer } = await setup();
    await writer.write(w.userId, () => appendBlock(writer.doc, block('b', 'a')));
    await enqueue('version-check', { docId: w.pageId }, at(5 * MIN), w.pageId);
    for (const minute of [3, 6, 9]) {
      clock.set(minute * MIN);
      await writer.write(w.userId, () => requireText(writer.doc, 'b').insert(0, '.'));
    }
    clock.set(5 * MIN);
    await runJobs(d);
    expect(await versions(w.pageId)).toEqual([]); // 5 minutes passed, but the last edit was 2 minutes ago
    const row = await outboxRow('version-check', w.pageId);
    expect(row?.run_after.getTime()).toBe(T0.getTime() + 10 * MIN); // it wakes up exactly when 10 minutes of editing are over
    clock.set(10 * MIN);
    await runJobs(d);
    expect((await versions(w.pageId)).map((v) => v.kind)).toEqual(['auto']);
    expect((await versions(w.pageId))[0]?.up_to_seq).toBe(4);
  });

  it('never creates a version when nothing changed since the last one', async () => {
    const { w, clock, d, writer } = await setup();
    await writer.write(w.userId, () => appendBlock(writer.doc, block('b', 'a')));
    await enqueue('version-check', { docId: w.pageId }, at(5 * MIN), w.pageId);
    clock.set(6 * MIN);
    await runJobs(d);
    await enqueue('version-check', { docId: w.pageId }, at(7 * MIN), `${w.pageId}-again`);
    clock.set(30 * MIN);
    await runJobs(d);
    expect(await versions(w.pageId)).toHaveLength(1);
  });
});

describe('trash purge', () => {
  it('deletes a page and its sub-pages only after 30 days on the injected clock, and keeps scheduling itself', async () => {
    const w = await mkWorld(db.q);
    const child = await mkPage(db.q, w.teamId, w.userId, w.pageId);
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    await db.q.query('UPDATE pages SET trashed_at = $2, trashed_root_id = $1 WHERE id = $1', [w.pageId, T0]);
    await db.q.query('UPDATE pages SET trashed_at = $2, trashed_root_id = $3 WHERE id = $1', [child, T0, w.pageId]);
    await db.q.query("DELETE FROM outbox WHERE kind = 'trash-purge'");
    await ensureTrashPurgeScheduled(d);
    const exists = async (id: string) => (await db.q.query('SELECT 1 FROM pages WHERE id = $1', [id])).rowCount > 0;

    clock.set(29 * 86_400_000);
    await runJobs(d);
    expect([await exists(w.pageId), await exists(child)]).toEqual([true, true]);
    clock.set(30 * 86_400_000 + 3_700_000);
    await runJobs(d);
    expect([await exists(w.pageId), await exists(child)]).toEqual([false, false]);
    const next = await outboxRow('trash-purge', 'global');
    expect(next?.state).toBe('pending'); // there is always a next sweep
  });
});

describe('failures, retries and the admin view', () => {
  it('a job that keeps failing ends up failed (visible and retryable), with backoff between attempts', async () => {
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const key = randomUUID();
    await enqueue('no-such-kind', { x: 1 }, T0, key);
    for (let i = 0; i < 3; i++) {
      await runJobs(d);
      clock.advance(10 * MIN);
    }
    const row = await outboxRow('no-such-kind', key);
    expect(row?.state).toBe('failed');
    expect(row?.attempts).toBe(3);
    const failed = (await listFailedOutbox(db.q)).find((r) => r.kind === 'no-such-kind');
    expect(failed?.last_error).toMatch(/no handler for job kind/);

    // an admin retries it, and this time a handler exists
    expect(await retryFailedOutbox(db.q, failed?.id ?? 0, clock.now())).toBe(true);
    let ran = 0;
    await runJobs(d, { 'no-such-kind': async () => { ran++; return { done: true }; } });
    expect(ran).toBe(1);
    expect((await outboxRow('no-such-kind', key))?.state).toBe('done');
  });

  it('a transient failure is retried after a pause and then succeeds, once', async () => {
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const key = randomUUID();
    await enqueue('flaky', {}, T0, key);
    let calls = 0;
    const flaky = { flaky: async () => { calls++; if (calls === 1) throw new Error('storage unavailable'); return { done: true } as const; } };
    await runJobs(d, flaky);
    expect(calls).toBe(1);
    await runJobs(d, flaky); // too soon: the backoff has not passed
    expect(calls).toBe(1);
    clock.advance(30_000);
    await runJobs(d, flaky);
    expect(calls).toBe(2);
    expect((await outboxRow('flaky', key))?.state).toBe('done');
  });
});
