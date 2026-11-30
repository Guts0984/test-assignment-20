import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import * as Y from 'yjs';
import { applyOverrides, authorshipRuns, deserializeIndex, indexLog } from '@docs/shared/authorship/authorship';
import { fragmentOf } from '@docs/shared/doc/build';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { assertInvariants, settle } from '../attacker/invariants';
import { startStack, type Stack } from '../attacker/stack';
import { startWorkers, type WorkerFleet } from '../attacker/worker-proc';
import { lcg, makeCrowd, waitForConnected } from '../attacker/world';

let ctx: WorkerContext;
let stack: Stack;
let fleet: WorkerFleet;
let pool: pg.Pool;

beforeAll(async () => {
  ctx = await createWorkerContext();
  stack = await startStack(ctx, { apis: 3, env: { COMPACTION_EVERY_N_UPDATES: '3' } });
  fleet = await startWorkers(ctx, 2);
  pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 4 });
}, 90_000);
afterAll(async () => {
  await fleet.close();
  await stack.close();
  await pool.end();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

type LogRow = { seq: number; author_id: string; created_at: Date; payload: Buffer };
const logOf = async (docId: string, after = 0): Promise<LogRow[]> =>
  (await pool.query<LogRow>('SELECT seq, author_id, created_at, payload FROM doc_updates WHERE doc_id = $1 AND seq > $2 ORDER BY seq', [docId, after])).rows;
const asLog = (rows: readonly LogRow[]) => rows.map((r) => ({ authorId: r.author_id, at: r.created_at.getTime(), update: new Uint8Array(r.payload) }));

/** Every snapshot, whatever moment it was taken, must give exactly the full replay: same document, same authors. */
const assertSnapshotsExact = async (docId: string): Promise<number> => {
  const full = await logOf(docId);
  const replay = new Y.Doc({ gc: false });
  for (const r of full) Y.applyUpdate(replay, new Uint8Array(r.payload));
  const authorsWhole = authorshipRuns(fragmentOf(replay), indexLog(asLog(full)));
  const snaps = await pool.query<{ up_to_seq: number; state: Buffer; authorship: unknown }>('SELECT up_to_seq, state, authorship FROM snapshots WHERE doc_id = $1 ORDER BY up_to_seq', [docId]);
  for (const s of snaps.rows) {
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, new Uint8Array(s.state));
    const tail = await logOf(docId, s.up_to_seq);
    for (const r of tail) Y.applyUpdate(doc, new Uint8Array(r.payload));
    expect(Buffer.from(Y.encodeStateAsUpdate(doc)).equals(Buffer.from(Y.encodeStateAsUpdate(replay))), `snapshot at ${s.up_to_seq} + tail differs from a full replay`).toBe(true);
    const viaSnapshot = authorshipRuns(fragmentOf(replay), indexLog(asLog(tail), applyOverrides(deserializeIndex(s.authorship as never), [])));
    expect(viaSnapshot, `authorship through the snapshot at ${s.up_to_seq}`).toEqual(authorsWhole);
  }
  return snaps.rowCount ?? 0;
};

describe('invariant 9: compaction loses nothing', () => {
  it('snapshots taken while people type, with workers killed mid-job, always equal a full replay, authors included', async () => {
    for (let iteration = 0; iteration < Math.max(1, Math.ceil(ctx.stressIterations / 3)); iteration++) {
      const rnd = lcg(9000 + iteration);
      const crowd = await makeCrowd(stack, pool, 5, { text: 'compaction ' });
      const docId = crowd.world.pageId;
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, docId, crowd.peers);

      for (let round = 0; round < 30; round++) {
        for (const p of crowd.peers) {
          if (rnd.chance(0.7)) p.type(rnd.int(40), String.fromCharCode(97 + rnd.int(26)));
          else p.del(rnd.int(40), 1);
        }
        if (round === 6 || round === 14) await fleet.workers[round === 6 ? 0 : 1]?.kill(); // in the middle of compaction work
        if (round === 10 || round === 20) await Promise.all(fleet.workers.filter((w) => !w.alive()).map((w) => w.restart()));
        await new Promise((r) => setTimeout(r, 25));
      }
      await Promise.all(fleet.workers.filter((w) => !w.alive()).map((w) => w.restart()));
      await settle(pool, docId, crowd.peers);

      // the workers finish whatever the killed ones left behind, from Postgres alone
      await waitFor(async () => (await pool.query("SELECT 1 FROM outbox WHERE kind = 'compaction' AND state <> 'done'")).rowCount === 0, { timeoutMs: 30_000, what: 'every compaction job to finish' });
      const taken = await assertSnapshotsExact(docId);
      expect(taken).toBeGreaterThan(0);
      expect((await pool.query("SELECT 1 FROM outbox WHERE state = 'failed'")).rowCount).toBe(0);
      await assertInvariants(pool, docId, crowd.peers);
      await Promise.all(crowd.peers.map((p) => p.close()));
    }
  }, 180_000);

  it('a client that connects after compaction gets the same document as one that watched it all, and the log was never rewritten', async () => {
    const crowd = await makeCrowd(stack, pool, 3, { text: 'late ' });
    const docId = crowd.world.pageId;
    await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
    await settle(pool, docId, crowd.peers);
    for (let i = 0; i < 40; i++) {
      crowd.peers[i % 3]?.type(0, String(i % 10));
      if (i % 3 === 2) await new Promise((r) => setTimeout(r, 30)); // a few separate updates, not one batch
    }
    await settle(pool, docId, crowd.peers);
    const before = (await logOf(docId)).map((r) => r.payload.toString('hex'));
    await waitFor(async () => (await pool.query('SELECT 1 FROM snapshots WHERE doc_id = $1', [docId])).rowCount !== 0, { timeoutMs: 30_000, what: 'a snapshot' });
    crowd.peers[0]?.type(0, 'z');
    await settle(pool, docId, crowd.peers);
    const after = (await logOf(docId)).map((r) => r.payload.toString('hex'));
    expect(after.slice(0, before.length)).toEqual(before);
    await assertSnapshotsExact(docId);
    await assertInvariants(pool, docId, crowd.peers);
    await Promise.all(crowd.peers.map((p) => p.close()));
  }, 120_000);
});
