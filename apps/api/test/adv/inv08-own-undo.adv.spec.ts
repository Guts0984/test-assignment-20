import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { assertInvariants, settle } from '../attacker/invariants';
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

describe('invariant 8: undo is your own', () => {
  it('two people type interleaved in one sentence; each undoes only their own text and everyone converges', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const rnd = lcg(8000 + iteration);
      const crowd = await makeCrowd(stack, pool, 2, { text: '' });
      const [p0, p1] = crowd.peers;
      const docId = crowd.world.pageId;
      if (!p0 || !p1) throw new Error('crowd');
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, docId, crowd.peers);

      const mine = { a: 0, b: 0 };
      for (let i = 0; i < 24; i++) {
        const who = rnd.chance(0.5) ? 'a' : 'b';
        (who === 'a' ? p0 : p1).type(rnd.int(30), who);
        mine[who]++;
        if (i % 4 === 3) await settle(pool, docId, crowd.peers); // let some of it cross, so the texts really interleave
      }
      await settle(pool, docId, crowd.peers);
      expect(p0.text().length).toBe(24);

      while (p0.undo()) await new Promise((r) => setTimeout(r, 5));
      await settle(pool, docId, crowd.peers);
      expect(p0.text()).toBe('b'.repeat(mine.b)); // only person A's characters are gone
      expect(p1.text()).toBe(p0.text());

      while (p1.undo()) await new Promise((r) => setTimeout(r, 5));
      await settle(pool, docId, crowd.peers);
      expect(p0.text()).toBe('');
      expect(p1.text()).toBe('');
      await assertInvariants(pool, docId, crowd.peers);
      crowd.peers.forEach((p) => p.close());
    }
  }, 120_000);
});
