import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { assertInvariants, settle } from '../attacker/invariants';
import { createPeer } from '../attacker/peer';
import { startStack, type Stack } from '../attacker/stack';
import { lcg, liveUrls, makeCrowd, waitForConnected } from '../attacker/world';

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

describe('invariant 6: access is revoked immediately', () => {
  it('once the revoke response returns, the person receives and writes nothing, and everyone else agrees', async () => {
    for (let iteration = 0; iteration < ctx.stressIterations; iteration++) {
      const rnd = lcg(6000 + iteration);
      const crowd = await makeCrowd(stack, pool, 4);
      const docId = crowd.world.pageId;
      const victim = crowd.users[3];
      if (!victim) throw new Error('no victim');
      const victimDevices = [crowd.peers[3], await createPeer({ urls: liveUrls(stack), token: victim.token, docId, firstUrl: 1 })];
      await Promise.all([...crowd.peers, ...victimDevices].map((p) => p && waitForConnected(p)));
      await settle(pool, docId, crowd.peers);

      // Everyone, the victim on two devices included, types without pause while the owner revokes.
      let typing = true;
      const typist = (async () => {
        while (typing) {
          for (const p of [...crowd.peers, ...victimDevices]) p?.type(rnd.int(40), String.fromCharCode(97 + rnd.int(26)));
          await new Promise((r) => setTimeout(r, 15));
        }
      })();
      await new Promise((r) => setTimeout(r, 150 + rnd.int(250)));

      const response = await crowd.world.owner.client.del(`/api/pages/${docId}/shares/${victim.id}`);
      const answeredAt = Date.now();
      expect(response.status).toBe(204);
      await new Promise((r) => setTimeout(r, 400));
      typing = false;
      await typist;

      // Nothing reached either of the victim's devices after the answer.
      for (const d of victimDevices) {
        const late = d?.events().filter((e) => e.at > answeredAt) ?? [];
        expect(late.map((e) => e.seq), 'updates delivered to a revoked device after the response').toEqual([]);
        await waitFor(() => (d?.revoked() ? true : undefined), { timeoutMs: 5000, what: 'the device being told it was revoked' });
      }
      // And nothing of theirs was committed once the revocation had taken effect. Each row records the ACL
      // version it was written under, so this needs no clocks: a row by the victim at or above the revoking
      // version would mean a write got through after the revocation.
      const revokedVersion = (await pool.query<{ acl_version: number }>('SELECT acl_version FROM page_access_log WHERE page_id = $1 AND user_id = $2 AND role IS NULL ORDER BY acl_version DESC LIMIT 1', [docId, victim.id])).rows[0]?.acl_version ?? 0;
      expect(revokedVersion).toBeGreaterThan(0);
      const after = await pool.query('SELECT seq FROM doc_updates WHERE doc_id = $1 AND author_id = $2 AND kind = $3 AND acl_version >= $4', [docId, victim.id, 'client', revokedVersion]);
      expect(after.rows, 'edits by the revoked person committed after the revocation').toEqual([]);
      const late = await pool.query('SELECT seq FROM doc_updates WHERE doc_id = $1 AND author_id = $2 AND created_at > $3', [docId, victim.id, new Date(answeredAt)]);
      expect(late.rows, 'edits by the revoked person that started after the response').toEqual([]);

      // Everyone who still has access ends up identical to the server, with every acknowledged edit in place.
      const remaining = crowd.peers.slice(0, 3);
      await settle(pool, docId, remaining, 45_000);
      await assertInvariants(pool, docId, remaining);
      for (const p of [...crowd.peers, ...victimDevices]) p?.close();
    }
  }, 150_000);
});
