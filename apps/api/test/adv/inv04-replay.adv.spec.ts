import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import * as Y from 'yjs';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { assertInvariants, settle } from '../attacker/invariants';
import { call, connect } from '../attacker/raw';
import { startStack, type Stack } from '../attacker/stack';
import { lcg, makeCrowd, waitForConnected } from '../attacker/world';

let ctx: WorkerContext;
let stack: Stack;
let pool: pg.Pool;

beforeAll(async () => {
  ctx = await createWorkerContext();
  stack = await startStack(ctx, { apis: 3 });
  pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 4 });
}, 60_000);
afterAll(async () => {
  await stack.close();
  await pool.end();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const shuffle = <T>(xs: readonly T[], rnd: ReturnType<typeof lcg>): T[] => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rnd.int(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
};

type Reply = { status: string; duplicate?: boolean; ok?: boolean };

/** Sends like a client does: on "retry" it waits a moment and sends the same message again. */
const sendLikeAClient = async (socket: Parameters<typeof call>[0], payload: unknown): Promise<Reply> => {
  let reply: Reply = { status: 'retry' };
  const again = (r: Reply): boolean => r.status === 'retry' || r.ok === false; // a transient server hiccup is also answered by sending again
  for (let attempt = 0; attempt < 30 && again(reply); attempt++) {
    reply = await call<Reply>(socket, 'doc:update', payload).catch(() => ({ status: 'retry' }));
    if (again(reply)) await new Promise((r) => setTimeout(r, 100));
  }
  return reply;
};

const rowCount = async (docId: string): Promise<number> => (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0;

describe('invariant 4: replays are harmless', () => {
  it('a batch sent 10 times through different copies in shuffled order, with partial overlaps, changes nothing', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const rnd = lcg(4000 + iteration);
      const crowd = await makeCrowd(stack, pool, 1, {});
      const typist = crowd.peers[0];
      if (!typist) throw new Error('no peer');
      await waitForConnected(typist);
      for (let i = 0; i < 40; i++) {
        typist.type(rnd.int(20), String.fromCharCode(97 + rnd.int(26)));
        if (i % 3 === 0) await new Promise((r) => setTimeout(r, 25)); // several separate updates, not one big batch
      }
      await settle(pool, crowd.world.pageId, crowd.peers);
      const docId = crowd.world.pageId;
      const batch = typist.acked().filter((a) => a.update.byteLength > 0);
      expect(batch.length).toBeGreaterThan(5);
      const docBefore = JSON.stringify(typist.json());
      const rows = await rowCount(docId);

      // The same client instance (same tab id) replays its own batch through every copy, ten times over.
      const sockets = await Promise.all(stack.apis.map((a) => connect(a.baseUrl, crowd.world.owner.token)));
      for (const s of sockets) await call(s, 'doc:join', { docId, tabId: typist.tabId, lastSeq: 0 });
      for (let round = 0; round < 10; round++) {
        const results = await Promise.all(
          shuffle(batch, rnd).map((a, i) => sendLikeAClient(sockets[i % sockets.length] as never, { docId, clientUpdateId: a.id, update: a.update })),
        );
        expect(results.filter((r) => !(r.status === "acked" && r.duplicate === true)).map((r) => JSON.stringify(r)), `round ${round}: replays that were not plain duplicates`).toEqual([]);
      }

      // Partial overlaps: merged runs and sub-ranges under fresh ids add nothing the log lacks. These do reach the
      // owner, which may ask for a retry under load, so a client-style resend loop is used.
      for (let round = 0; round < 5; round++) {
        const start = rnd.int(batch.length - 2);
        const merged = Y.mergeUpdates(batch.slice(start, start + 2 + rnd.int(3)).map((a) => a.update));
        const r = await sendLikeAClient(sockets[round % 3] as never, { docId, clientUpdateId: crypto.randomUUID(), update: merged });
        expect(r).toMatchObject({ status: 'acked', duplicate: true });
      }

      expect(await rowCount(docId)).toBe(rows); // the history did not grow
      await settle(pool, docId, crowd.peers);
      expect(JSON.stringify(typist.json())).toBe(docBefore);
      await assertInvariants(pool, docId, crowd.peers);
      sockets.forEach((s) => s.close());
      crowd.peers.forEach((p) => p.close());
    }
  }, 120_000);
});
