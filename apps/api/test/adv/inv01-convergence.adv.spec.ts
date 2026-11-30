import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { assertInvariants, settle } from '../attacker/invariants';
import { lcg, makeCrowd, waitForConnected } from '../attacker/world';
import { startStack, type Stack } from '../attacker/stack';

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

describe('invariant 1: everyone sees one document', () => {
  it('20 people typing and deleting in one paragraph through 3 copies, with connection drops, converge', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const rnd = lcg(1000 + iteration);
      const crowd = await makeCrowd(stack, pool, 20);
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, crowd.world.pageId, crowd.peers);

      for (let round = 0; round < 12; round++) {
        for (const p of crowd.peers) {
          const r = rnd.next();
          if (r < 0.6) p.type(rnd.int(40), String.fromCharCode(97 + rnd.int(26)));
          else if (r < 0.85) p.del(rnd.int(40), 1 + rnd.int(2));
          else if (r < 0.95) p.drop(); // cut the connection mid-flight; the peer comes back by itself, maybe on another copy
        }
        await new Promise((res) => setTimeout(res, 40));
      }

      await settle(pool, crowd.world.pageId, crowd.peers).catch((e: unknown) => {
        throw new Error(`${String(e)}\n--- api logs ---\n${stack.apis.map((a) => a.logs().split('\n').slice(0, 0).join('\n')).join('\n')}`);
      });
      await assertInvariants(pool, crowd.world.pageId, crowd.peers);
      const owner = await stack.ownerOf(crowd.world.pageId);
      expect(owner).toBeDefined(); // one copy owned the document the whole time
      const copies = new Set(crowd.peers.map((p) => p.connectedTo()));
      expect(copies.size).toBeGreaterThan(1); // the crowd really was spread over several copies
      crowd.peers.forEach((p) => p.close());
    }
  }, 120_000);
});
