import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { anchoredText, createAnchor } from '@docs/shared/anchors/anchors';
import { requireText } from '@docs/shared/doc/build';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { createClient } from '../attacker/client';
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

type Thread = { id: string; state: string; anchor: { start: string; end: string } };

describe('invariant 11: comments stay with their text', () => {
  it('a thread survives concurrent edits around it, goes detached when its text is deleted, and returns when the version is restored', async () => {
    for (let iteration = 0; iteration < Math.max(1, Math.ceil(ctx.stressIterations / 2)); iteration++) {
      const rnd = lcg(11000 + iteration);
      const crowd = await makeCrowd(stack, pool, 5, { text: 'the quick brown fox jumps' });
      const docId = crowd.world.pageId;
      const owner = crowd.peers[0];
      if (!owner) throw new Error('crowd');
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, docId, crowd.peers);
      const ownerRest = createClient(stack.api(1).baseUrl, { token: crowd.world.owner.token });

      const from = owner.text().indexOf('brown fox');
      const made = createAnchor(requireText(owner.engine.getDoc(), 'b1'), from, from + 9);
      if (!made.ok) throw new Error('anchor');
      const created = await ownerRest.post<Thread>(`/api/pages/${docId}/comments`, { anchor: { start: Buffer.from(made.value.start).toString('base64'), end: Buffer.from(made.value.end).toString('base64') }, quote: 'brown fox', body: 'check this' });
      expect(created.status).toBe(201);
      const version = await ownerRest.post<{ id: string }>(`/api/pages/${docId}/versions`, { label: 'with the fox' });

      // Everyone types around the fragment at the same time (at its start of line and its end), never inside it.
      for (let round = 0; round < 8; round++) {
        for (const p of crowd.peers) {
          if (rnd.chance(0.5)) p.type(0, String.fromCharCode(97 + rnd.int(26)));
          else p.type(10_000, String.fromCharCode(65 + rnd.int(26)));
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      await settle(pool, docId, crowd.peers);
      const anchor = (t: Thread) => ({ start: new Uint8Array(Buffer.from(t.anchor.start, 'base64')), end: new Uint8Array(Buffer.from(t.anchor.end, 'base64')) });
      for (const p of crowd.peers) expect(anchoredText(p.engine.getDoc(), anchor(created.body))).toBe('brown fox'); // it moved with the text on every client
      expect((await ownerRest.get<Thread[]>(`/api/pages/${docId}/comments`)).body[0]?.state).toBe('open');

      // The owner deletes the whole fragment: the thread is kept, marked detached.
      const at = owner.text().indexOf('brown fox');
      owner.del(at, 9);
      await settle(pool, docId, crowd.peers);
      await waitFor(async () => ((await ownerRest.get<Thread[]>(`/api/pages/${docId}/comments`)).body[0]?.state === 'detached' ? true : undefined), { what: 'the thread to detach' });
      for (const p of crowd.peers) expect(anchoredText(p.engine.getDoc(), anchor(created.body))).toBeUndefined();

      // Restoring the version brings the fragment back, and the thread with it.
      expect((await ownerRest.post(`/api/pages/${docId}/versions/${version.body.id}/restore`)).status).toBe(200);
      await settle(pool, docId, crowd.peers);
      const after = (await ownerRest.get<Thread[]>(`/api/pages/${docId}/comments`)).body[0];
      expect(after?.state).toBe('open');
      for (const p of crowd.peers) expect(anchoredText(p.engine.getDoc(), anchor(after as Thread))).toBe('brown fox');
      await assertInvariants(pool, docId, crowd.peers);
      crowd.peers.forEach((p) => p.close());
    }
  }, 150_000);
});
