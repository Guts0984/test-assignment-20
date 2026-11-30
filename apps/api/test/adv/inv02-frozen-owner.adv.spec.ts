import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createClientFor } from '../attacker/internal';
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

const count = async (docId: string): Promise<number> => (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0;

describe('invariant 2: one owner even when a copy freezes mid-edit', () => {
  it('a frozen owner is replaced within the budget, its late writes never reach Postgres, and everyone converges', async () => {
    for (let iteration = 0; iteration < Math.max(1, Math.ceil(ctx.stressIterations / 3)); iteration++) {
      const rnd = lcg(2000 + iteration);
      const crowd = await makeCrowd(stack, pool, 6);
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, crowd.world.pageId, crowd.peers);
      const docId = crowd.world.pageId;
      const oldOwner = await waitFor(async () => (await stack.ownerOf(docId)) ?? undefined, { what: 'an owner' });

      let typing = true;
      const typist = (async () => {
        while (typing) {
          crowd.peers[rnd.int(crowd.peers.length)]?.type(rnd.int(30), String.fromCharCode(97 + rnd.int(26)));
          await new Promise((r) => setTimeout(r, 60));
        }
      })();

      await new Promise((r) => setTimeout(r, 300));
      const epochBefore = (await pool.query<{ epoch: number }>('SELECT epoch FROM doc_leases WHERE doc_id = $1', [docId])).rows[0]?.epoch ?? 0;
      const frozenAt = Date.now();
      oldOwner.stop(); // docker pause
      const newOwner = await waitFor(
        async () => {
          const o = await stack.ownerOf(docId);
          return o && o.index !== oldOwner.index ? o : undefined;
        },
        { timeoutMs: 15_000, intervalMs: 50, what: 'another copy to take over' },
      );
      const takeoverMs = Date.now() - frozenAt;
      expect(takeoverMs).toBeLessThan(5000);
      expect(newOwner.index).not.toBe(oldOwner.index);

      // The takeover only matters if edits flow again under the new owner.
      const before = await count(docId);
      await waitFor(async () => ((await count(docId)) > before ? true : undefined), { timeoutMs: 15_000, what: 'edits landing under the new owner' });

      oldOwner.cont(); // wakes up still believing it owns the document
      const stale = await createClientFor(oldOwner.internalAddr)
        .forwardEdit(docId, crowd.users[1]?.id ?? '', crowd.peers[1]?.tabId ?? '')
        .catch((e: unknown) => ({ status: `error: ${String(e)}` }));
      expect(stale.status === 'retry' || stale.status.startsWith('error')).toBe(true); // never "acked" by the copy that lost the lease

      await new Promise((r) => setTimeout(r, 1500));
      typing = false;
      await typist;
      await settle(pool, docId, crowd.peers, 45_000);
      await assertInvariants(pool, docId, crowd.peers);

      const epochAfter = (await pool.query<{ epoch: number }>('SELECT epoch FROM doc_leases WHERE doc_id = $1', [docId])).rows[0]?.epoch ?? 0;
      expect(epochAfter).toBeGreaterThan(epochBefore);
      crowd.peers.forEach((p) => p.close());
    }
  }, 180_000);
});
