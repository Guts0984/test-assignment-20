import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { registerUser, type TestUser } from '../attacker/fx';
import { assertInvariants, settle } from '../attacker/invariants';
import { startStack, type Stack } from '../attacker/stack';
import { lcg, makeCrowd, waitForConnected } from '../attacker/world';

let ctx: WorkerContext;
let stack: Stack;
let pool: pg.Pool;
let admin: TestUser;

beforeAll(async () => {
  ctx = await createWorkerContext();
  stack = await startStack(ctx, { apis: 3 });
  pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 4 });
  admin = await registerUser(stack.api(0).baseUrl, { email: 'admin@example.test' });
}, 60_000);
afterAll(async () => {
  await stack.close();
  await pool.end();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

type Instance = { id: string; live: boolean };
type LeaseEvent = { docId: string; reason: string; toHolder: string | null; epoch: number };

describe('administration: moving a document to another copy while people type', () => {
  it('the admin page shows who holds what, and a move loses no edit and duplicates none', async () => {
    for (let iteration = 0; iteration < Math.max(1, Math.ceil(ctx.stressIterations / 3)); iteration++) {
      const rnd = lcg(5100 + iteration);
      const crowd = await makeCrowd(stack, pool, 5);
      const docId = crowd.world.pageId;
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, docId, crowd.peers);

      const holderBefore = (await pool.query<{ holder: string }>('SELECT holder FROM doc_leases WHERE doc_id = $1', [docId])).rows[0]?.holder ?? '';
      const leases = await admin.client.get<{ docId: string; holder: string; epoch: number }[]>('/api/admin/leases?limit=100');
      expect(leases.body.find((l) => l.docId === docId)?.holder).toBe(holderBefore);

      let typing = true;
      const typist = (async () => {
        while (typing) {
          crowd.peers[rnd.int(crowd.peers.length)]?.type(rnd.int(30), String.fromCharCode(97 + rnd.int(26)));
          await new Promise((r) => setTimeout(r, 40));
        }
      })();

      const instances = (await admin.client.get<Instance[]>('/api/admin/instances')).body.filter((i) => i.live);
      expect(instances.length).toBe(3);
      const target = instances.find((i) => i.id !== holderBefore);
      if (!target) throw new Error('no other live copy');
      const moved = await admin.client.post(`/api/admin/docs/${docId}/move`, { target: target.id });
      expect(moved.status).toBe(204);
      await waitFor(async () => (await pool.query<{ holder: string }>('SELECT holder FROM doc_leases WHERE doc_id = $1', [docId])).rows[0]?.holder === target.id || undefined, { timeoutMs: 15_000, what: 'the target copy to take the document' });

      const before = (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0;
      await waitFor(async () => ((await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0) > before || undefined, { timeoutMs: 15_000, what: 'edits landing on the new copy' });
      typing = false;
      await typist;
      await settle(pool, docId, crowd.peers);

      const events = (await admin.client.get<LeaseEvent[]>(`/api/admin/lease-events?docId=${docId}`)).body;
      expect(events.some((e) => e.reason === 'handoff' && e.toHolder === target.id)).toBe(true);
      expect(events.some((e) => e.reason === 'handoff' && e.toHolder === null)).toBe(true); // the old holder's release is recorded too
      const epochs = events.filter((e) => e.toHolder !== null).map((e) => e.epoch).sort((a, b) => a - b);
      expect(new Set(epochs).size).toBe(epochs.length); // every acquisition has its own epoch
      await assertInvariants(pool, docId, crowd.peers);
      await Promise.all(crowd.peers.map((p) => p.close()));
    }
  }, 180_000);

  it('only service admins can move a document, and a copy that does not exist is refused', async () => {
    const crowd = await makeCrowd(stack, pool, 2);
    const docId = crowd.world.pageId;
    expect((await crowd.world.owner.client.post(`/api/admin/docs/${docId}/move`, { target: 'api-1' })).status).toBe(403);
    expect((await admin.client.post(`/api/admin/docs/${docId}/move`, { target: 'nonexistent' })).status).toBe(400);
    await Promise.all(crowd.peers.map((p) => p.close()));
  }, 60_000);
});
