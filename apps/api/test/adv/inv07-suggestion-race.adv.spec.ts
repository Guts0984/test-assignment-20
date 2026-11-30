import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { requireText } from '@docs/shared/doc/build';
import { MARK_INSERT } from '@docs/shared/doc/schema';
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

describe('invariant 7: a suggestion is decided once', () => {
  it('simultaneous accepts and rejects through all copies give one decision, the same for everyone', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const crowd = await makeCrowd(stack, pool, 3);
      const [owner, suggester, other] = crowd.peers;
      const docId = crowd.world.pageId;
      if (!owner || !suggester || !other) throw new Error('crowd');
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, docId, crowd.peers);

      const sid = randomUUID();
      suggester.editBlock((d) => requireText(d, 'b1').insert(requireText(d, 'b1').length, ' maybe', { [MARK_INSERT]: { sid, author: crowd.users[1]?.id } }));
      await settle(pool, docId, crowd.peers);

      const ownerOnCopy = (i: number) => createClient(stack.api(i % 3).baseUrl, { token: crowd.world.owner.token });
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => ownerOnCopy(i).request('POST', `/api/pages/${docId}/suggestions/${sid}/decision`, { body: { decision: i % 2 ? 'accept' : 'reject' } })));
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status !== 200).every((r) => r.status === 409)).toBe(true);

      await settle(pool, docId, crowd.peers);
      const row = (await pool.query<{ state: string }>('SELECT state FROM suggestions WHERE id = $1', [sid])).rows[0];
      expect(['accepted', 'rejected']).toContain(row?.state);
      const texts = new Set(crowd.peers.map((p) => p.text()));
      expect(texts.size).toBe(1); // identical everywhere
      expect([...texts][0]?.includes('maybe')).toBe(row?.state === 'accepted');
      await assertInvariants(pool, docId, crowd.peers);
      crowd.peers.forEach((p) => p.close());
    }
  }, 120_000);

  it('accepting while someone edits the suggestion text gives every client the same result', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const crowd = await makeCrowd(stack, pool, 3);
      const [, suggester, editor] = crowd.peers;
      const docId = crowd.world.pageId;
      if (!suggester || !editor) throw new Error('crowd');
      await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
      await settle(pool, docId, crowd.peers);
      const author = crowd.users[1]?.id;

      const sid = randomUUID();
      suggester.editBlock((d) => requireText(d, 'b1').insert(requireText(d, 'b1').length, ' idea', { [MARK_INSERT]: { sid, author } }));
      await settle(pool, docId, crowd.peers);

      const at = editor.text().indexOf(' idea') + ' idea'.length; // right after the suggested text, still inside the suggestion
      const accept = createClient(stack.api(1).baseUrl, { token: crowd.world.owner.token }).post(`/api/pages/${docId}/suggestions/${sid}/decision`, { decision: 'accept' });
      editor.editBlock((d) => requireText(d, 'b1').insert(at, 'XYZ', { [MARK_INSERT]: { sid, author } })); // changing the suggestion's own text at the same moment
      expect((await accept).status).toBe(200);

      await settle(pool, docId, crowd.peers);
      const texts = new Set(crowd.peers.map((p) => p.text()));
      expect(texts.size).toBe(1);
      const final = [...texts][0] ?? '';
      expect(final.includes('idea')).toBe(true); // accepted text is plain text now
      if (final.includes('XYZ')) expect(editor.rejected()).toEqual([]); // the edit made it in before the decision, and became part of it
      else expect(editor.rejected().map((e) => e.code)).toEqual(['SUGGESTION_ALREADY_DECIDED']); // it arrived after: refused, and visible to its author
      await assertInvariants(pool, docId, crowd.peers);
      crowd.peers.forEach((p) => p.close());
    }
  }, 120_000);
});
