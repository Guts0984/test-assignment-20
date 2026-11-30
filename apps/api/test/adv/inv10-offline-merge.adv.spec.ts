import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { appendBlock, block, requireText } from '@docs/shared/doc/build';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { createClient } from '../attacker/client';
import { assertInvariants, settle } from '../attacker/invariants';
import { startStack, type Stack } from '../attacker/stack';
import { makeCrowd, waitForConnected } from '../attacker/world';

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

describe('invariant 10: offline edits merge', () => {
  it('two devices edit offline, the owner protects their section meanwhile: allowed edits land, forbidden ones are rejected and visible, nothing doubles', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const crowd = await makeCrowd(stack, pool, 3);
      const [owner, e1, e2] = crowd.peers;
      const docId = crowd.world.pageId;
      if (!owner || !e1 || !e2) throw new Error('crowd');
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      owner.editBlock((d) => appendBlock(d, block('b2', 'locked text')));
      await settle(pool, docId, crowd.peers);

      // Both devices go offline and keep working: one edit per block, each kept as its own pending update.
      e1.goOffline();
      e2.goOffline();
      const edit = (p: typeof e1, bid: string, at: number, text: string) => {
        p.editBlock((d) => requireText(d, bid).insert(at, text));
        p.engine.flush();
      };
      edit(e1, 'b1', 0, 'one-free ');
      edit(e1, 'b2', 0, 'one-locked ');
      edit(e1, 'b1', 10_000, '+');
      edit(e2, 'b2', 4, 'two-locked ');
      edit(e2, 'b1', 0, 'two-free ');
      expect(e1.outbox().length).toBeGreaterThan(2);
      expect(e1.engine.saveState()).toBe('offline'); // and honest about it

      // While they were away the owner protected the second block.
      const protectedNow = await createClient(stack.api(2).baseUrl, { token: crowd.world.owner.token }).post(`/api/pages/${docId}/protections`, { blockIds: ['b2'], allowedUserIds: [] });
      expect(protectedNow.status).toBe(201);

      e1.goOnline();
      e2.goOnline();
      await settle(pool, docId, crowd.peers, 45_000);

      const final = owner.text();
      expect(final).toContain('one-free');
      expect(final).toContain('two-free');
      expect(final.split('|')[1]).toBe('locked text'); // the protected block is exactly as it was
      expect(e1.rejected().map((e) => e.code)).toEqual(['SECTION_PROTECTED']); // visible to the author as rejected
      expect(e2.rejected().map((e) => e.code)).toEqual(['SECTION_PROTECTED']);
      expect(new Set(crowd.peers.map((p) => p.text())).size).toBe(1);
      const dup = await pool.query('SELECT client_update_id FROM doc_updates WHERE doc_id = $1 AND kind = $2 GROUP BY client_update_id HAVING count(*) > 1', [docId, 'client']);
      expect(dup.rowCount).toBe(0); // nothing doubled
      await assertInvariants(pool, docId, crowd.peers);
      crowd.peers.forEach((p) => p.close());
    }
  }, 120_000);
});
