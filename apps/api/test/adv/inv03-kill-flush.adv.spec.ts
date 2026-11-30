import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { loadTestkitEnv } from '@docs/testkit/env';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { assertInvariants, settle } from '../attacker/invariants';
import { startStack, type Stack } from '../attacker/stack';
import { lcg, makeCrowd, waitForConnected } from '../attacker/world';

// FLUSHALL only ever runs against the dedicated chaos Redis, never the shared one.
const chaosUrl = loadTestkitEnv().REDIS_CHAOS_URL;

let ctx: WorkerContext;
let stack: Stack;
let pool: pg.Pool;
let chaos: Redis;

beforeAll(async () => {
  if (!chaosUrl) throw new Error('REDIS_CHAOS_URL is required for the Redis-loss tests');
  ctx = await createWorkerContext();
  stack = await startStack(ctx, { apis: 3, redisUrl: chaosUrl, redisPrefix: ctx.redisPrefix });
  pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 4 });
  chaos = new Redis(chaosUrl);
}, 60_000);
afterAll(async () => {
  await stack.close();
  await pool.end();
  await deletePrefix(chaosUrl ?? ctx.redisUrl, ctx.redisPrefix);
  chaos.disconnect();
});

describe('invariant 3: what was acknowledged is never lost', () => {
  it('kill -9 on the owner and FLUSHALL right after an ack lose nothing, and the document is back in under 5 seconds', async () => {
    for (let iteration = 0; iteration < Math.max(1, Math.ceil(ctx.stressIterations / 3)); iteration++) {
      const rnd = lcg(3000 + iteration);
      const crowd = await makeCrowd(stack, pool, 5);
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, crowd.world.pageId, crowd.peers);
      const docId = crowd.world.pageId;
      const owner = await waitFor(async () => (await stack.ownerOf(docId)) ?? undefined, { what: 'an owner' });
      const survivor = crowd.peers.find((p) => p.connectedTo() && !p.connectedTo()?.endsWith(owner.baseUrl.slice(-5))) ?? crowd.peers[0];

      // A peer types, and the instant the server acknowledges it, the owner dies and Redis is wiped.
      const typist = crowd.peers[0];
      const ackedBefore = typist?.acked().length ?? 0;
      typist?.type(2, 'ACKED-BEFORE-CRASH');
      await waitFor(() => ((typist?.acked().length ?? 0) > ackedBefore ? true : undefined), { timeoutMs: 10_000, intervalMs: 1, what: 'the ack' });
      const survivedUpdate = typist?.acked().at(-1);
      const killedAt = Date.now();
      await Promise.all([owner.kill(), chaos.flushall()]);

      // An edit that was never acknowledged stays on its client and is sent again.
      const lonely = crowd.peers[crowd.peers.length - 1];
      lonely?.type(0, 'UNACKED');

      // Someone on another copy keeps working; the first acked edit after the crash proves the document is hosted again.
      const worker = survivor ?? crowd.peers[1];
      const baseline = worker?.acked().length ?? 0;
      worker?.type(1, String.fromCharCode(97 + rnd.int(26)));
      await waitFor(() => ((worker?.acked().length ?? 0) > baseline ? true : undefined), { timeoutMs: 15_000, intervalMs: 20, what: 'the document to accept edits again' });
      expect(Date.now() - killedAt).toBeLessThan(5000);

      await settle(pool, docId, crowd.peers, 45_000);
      await assertInvariants(pool, docId, crowd.peers);
      const stored = await pool.query('SELECT 1 FROM doc_updates WHERE doc_id = $1 AND client_update_id = $2', [docId, survivedUpdate?.id]);
      expect(stored.rowCount).toBe(1); // the acknowledged edit is in Postgres after the crash
      expect(crowd.peers[0]?.text()).toContain('ACKED-BEFORE-CRASH');
      expect(crowd.peers[0]?.text()).toContain('UNACKED'); // and the one that was never acknowledged was resent, not lost
      await owner.restart(); // leave a full stack for the next round
      crowd.peers.forEach((p) => p.close());
    }
  }, 180_000);

  it('the system keeps working with Redis completely gone: edits are forwarded and delivered without it', async () => {
    const crowd = await makeCrowd(stack, pool, 4);
    await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
    await settle(pool, crowd.world.pageId, crowd.peers);
    await chaos.flushall();
    crowd.peers.forEach((p, i) => p.type(i, String(i)));
    await settle(pool, crowd.world.pageId, crowd.peers, 45_000);
    await assertInvariants(pool, crowd.world.pageId, crowd.peers);
    crowd.peers.forEach((p) => p.close());
  }, 90_000);
});
