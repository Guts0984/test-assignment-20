import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { withTransaction } from '../../src/queryable';
import { acquireLease, readLease, releaseLease, renewLease, requestHandoff } from '../../src/sql/lease';
import { appendUpdate, headSeq, insertSnapshot, latestSnapshot, readLog, type AppendInput } from '../../src/sql/log';
import { mkWorld, useDb } from '../helpers';

const db = useDb();
const T0 = new Date('2026-01-01T00:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const TTL = 3000;

const take = (docId: string, me: string, now: Date) => acquireLease(db.pool, { docId, me, addr: `${me}:3001`, now, ttlMs: TTL, reason: 'acquire' });

const input = (w: { pageId: string; userId: string }, me: string, epoch: number, over: Partial<AppendInput> = {}): AppendInput => ({
  docId: w.pageId, me, epoch, clientId: randomUUID(), clientUpdateId: randomUUID(), authorId: w.userId,
  yjsClientId: 7, aclVersion: 0, kind: 'client', payload: new Uint8Array([1, 2, 3]), now: T0, ...over,
});

const append = (i: AppendInput) => withTransaction(db.pool, (q) => appendUpdate(q, i));
const rows = async (docId: string) => (await db.q.query<{ seq: number; lease_epoch: number }>('SELECT seq, lease_epoch FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [docId])).rows;

describe('lease', () => {
  it('first acquire gets epoch 1, a live lease cannot be taken, an expired one can (epoch 2)', async () => {
    const w = await mkWorld(db.q);
    expect(await take(w.pageId, 'a', at(0))).toBe(1);
    expect(await take(w.pageId, 'b', at(TTL - 1))).toBeUndefined();
    expect(await take(w.pageId, 'b', at(TTL))).toBeUndefined(); // expires_at < now is strict
    expect(await take(w.pageId, 'b', at(TTL + 1))).toBe(2);
    const lease = await readLease(db.q, w.pageId);
    expect([lease?.holder, lease?.epoch]).toEqual(['b', 2]);
    const events = await db.q.query<{ from_holder: string | null; to_holder: string; epoch: number }>('SELECT from_holder, to_holder, epoch FROM lease_events WHERE doc_id = $1 ORDER BY id', [w.pageId]);
    expect(events.rows).toEqual([{ from_holder: null, to_holder: 'a', epoch: 1 }, { from_holder: 'a', to_holder: 'b', epoch: 2 }]);
  });

  it('of 12 copies racing for a free document exactly one wins', async () => {
    const w = await mkWorld(db.q);
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => take(w.pageId, `copy-${i}`, at(0))));
    expect(results.filter((e) => e !== undefined)).toEqual([1]);
  });

  it('of 12 copies racing for an expired lease exactly one takes over, epoch grows by one', async () => {
    const w = await mkWorld(db.q);
    await take(w.pageId, 'dead', at(0));
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => take(w.pageId, `copy-${i}`, at(TTL + 10))));
    expect(results.filter((e) => e !== undefined)).toEqual([2]);
  });

  it('only the holder under the current epoch can renew', async () => {
    const w = await mkWorld(db.q);
    await take(w.pageId, 'a', at(0));
    expect(await renewLease(db.q, { docId: w.pageId, me: 'a', epoch: 1, now: at(1000), ttlMs: TTL })).toBeDefined();
    expect(await renewLease(db.q, { docId: w.pageId, me: 'b', epoch: 1, now: at(1000), ttlMs: TTL })).toBeUndefined();
    expect(await renewLease(db.q, { docId: w.pageId, me: 'a', epoch: 9, now: at(1000), ttlMs: TTL })).toBeUndefined();
    expect(await take(w.pageId, 'b', at(1000 + TTL - 1))).toBeUndefined(); // renewal moved the expiry
  });

  it('a handoff reserves the lease for its target until the grace period passes', async () => {
    const w = await mkWorld(db.q);
    await take(w.pageId, 'a', at(0));
    expect(await requestHandoff(db.q, w.pageId, 'b')).toBe(true);
    expect(await releaseLease(db.q, { docId: w.pageId, me: 'a', epoch: 1, now: at(100), graceMs: 1000 })).toBe(true);
    expect(await take(w.pageId, 'c', at(200))).toBeUndefined();
    expect(await take(w.pageId, 'b', at(200))).toBe(2);
  });

  it('an unclaimed handoff becomes free for anyone after the grace period', async () => {
    const w = await mkWorld(db.q);
    await take(w.pageId, 'a', at(0));
    await requestHandoff(db.q, w.pageId, 'b');
    await releaseLease(db.q, { docId: w.pageId, me: 'a', epoch: 1, now: at(100), graceMs: 1000 });
    expect(await take(w.pageId, 'c', at(1200))).toBe(2);
  });
});

describe('fenced append', () => {
  it('50 parallel appends from the holder get seqs 1..50 with no gaps and no duplicates', async () => {
    const w = await mkWorld(db.q);
    const epoch = (await take(w.pageId, 'a', at(0))) ?? 0;
    const res = await Promise.all(Array.from({ length: 50 }, () => append(input(w, 'a', epoch))));
    expect(res.every((r) => r.ok)).toBe(true);
    expect((await rows(w.pageId)).map((r) => r.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  });

  it('a copy that lost the lease writes nothing even though it believes it still holds it', async () => {
    const w = await mkWorld(db.q);
    const epochA = (await take(w.pageId, 'a', at(0))) ?? 0;
    await append(input(w, 'a', epochA));
    expect(await take(w.pageId, 'b', at(TTL + 5))).toBe(2); // a is "paused" past its expiry
    const woken = await append(input(w, 'a', epochA)); // a wakes up and tries with its old epoch
    expect(woken).toEqual({ ok: false, reason: 'LEASE_LOST' });
    const same = await append(input(w, 'b', epochA)); // right epoch, wrong holder
    expect(same).toEqual({ ok: false, reason: 'LEASE_LOST' });
    expect((await rows(w.pageId)).map((r) => [r.seq, r.lease_epoch])).toEqual([[1, 1]]);
  });

  it('a write racing a takeover either lands before it or is rejected, never after', async () => {
    for (let i = 0; i < db.ctx.stressIterations * 5; i++) {
      const w = await mkWorld(db.q);
      const epochA = (await take(w.pageId, 'a', at(0))) ?? 0;
      const [wrote, took] = await Promise.all([append(input(w, 'a', epochA)), take(w.pageId, 'b', at(TTL + 5))]);
      expect(took).toBe(2);
      const stored = await rows(w.pageId);
      expect(stored.every((r) => r.lease_epoch === 1)).toBe(true);
      expect(stored).toHaveLength(wrote.ok ? 1 : 0);
      expect(await append(input(w, 'a', epochA))).toEqual({ ok: false, reason: 'LEASE_LOST' });
    }
  });

  it('the same update sent 10 times in parallel is stored once and every sender gets the same seq', async () => {
    const w = await mkWorld(db.q);
    const epoch = (await take(w.pageId, 'a', at(0))) ?? 0;
    const one = input(w, 'a', epoch);
    const res = await Promise.all(Array.from({ length: 10 }, () => append(one)));
    const seqs = new Set(res.flatMap((r) => (r.ok ? [r.seq] : [])));
    expect([...seqs]).toEqual([1]);
    expect(res.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
    expect(await rows(w.pageId)).toHaveLength(1);
  });

  it('the database itself refuses a row with the wrong epoch, whatever the application does', async () => {
    const w = await mkWorld(db.q);
    await take(w.pageId, 'a', at(0));
    const sql = `INSERT INTO doc_updates (doc_id, seq, client_id, client_update_id, author_id, yjs_client_id, lease_epoch, acl_version, kind, payload, created_at)
                 VALUES ($1, 1, $2, $3, $4, 7, $5, 0, 'client', $6, now())`;
    const forged = (epoch: number) => db.q.query(sql, [w.pageId, randomUUID(), randomUUID(), w.userId, epoch, Buffer.from([1])]);
    await expect(forged(0)).rejects.toThrow(/LEASE_FENCE/);
    await expect(forged(2)).rejects.toThrow(/LEASE_FENCE/);
    await expect(forged(1)).resolves.toBeDefined();
  });

  it('the update log cannot be rewritten', async () => {
    const w = await mkWorld(db.q);
    const epoch = (await take(w.pageId, 'a', at(0))) ?? 0;
    await append(input(w, 'a', epoch));
    await expect(db.q.query('UPDATE doc_updates SET payload = $2 WHERE doc_id = $1', [w.pageId, Buffer.from([9])])).rejects.toThrow(/append-only/);
  });

  it('a rolled-back write leaves no gap in the sequence', async () => {
    const w = await mkWorld(db.q);
    const epoch = (await take(w.pageId, 'a', at(0))) ?? 0;
    await append(input(w, 'a', epoch));
    await expect(withTransaction(db.pool, async (q) => { await appendUpdate(q, input(w, 'a', epoch)); throw new Error('boom'); })).rejects.toThrow('boom');
    await append(input(w, 'a', epoch));
    expect((await rows(w.pageId)).map((r) => r.seq)).toEqual([1, 2]);
  });

  it('rejects oversize payloads and out-of-range client ids at the constraint level', async () => {
    const w = await mkWorld(db.q);
    const epoch = (await take(w.pageId, 'a', at(0))) ?? 0;
    await expect(append(input(w, 'a', epoch, { payload: new Uint8Array(4 * 1024 * 1024 + 1) }))).rejects.toThrow(/payload_size/);
    await expect(append(input(w, 'a', epoch, { yjsClientId: 0 }))).rejects.toThrow(/yjs_client/);
    await expect(append(input(w, 'a', epoch, { kind: 'x' as 'client' }))).rejects.toThrow(/kind/);
  });

  it('reads the log in order and snapshots are idempotent', async () => {
    const w = await mkWorld(db.q);
    const epoch = (await take(w.pageId, 'a', at(0))) ?? 0;
    for (let i = 0; i < 5; i++) await append(input(w, 'a', epoch, { payload: new Uint8Array([i]) }));
    expect((await readLog(db.q, w.pageId, 2)).map((r) => r.seq)).toEqual([3, 4, 5]);
    expect((await readLog(db.q, w.pageId, 0, 2)).map((r) => r.payload[0])).toEqual([0, 1]);
    expect(await headSeq(db.q, w.pageId)).toBe(5);
    const snap = { docId: w.pageId, upToSeq: 3, state: new Uint8Array([7]), authorship: [[1, []]], now: T0 };
    const both = await Promise.all([insertSnapshot(db.q, snap), insertSnapshot(db.q, snap)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect((await latestSnapshot(db.q, w.pageId))?.upToSeq).toBe(3);
    expect(await latestSnapshot(db.q, w.pageId, 2)).toBeUndefined();
  });
});
