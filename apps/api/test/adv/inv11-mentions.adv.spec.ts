import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type * as Y from 'yjs';
import { element, requireBlock } from '@docs/shared/doc/build';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { createClient } from '../attacker/client';
import { joinTeam, registerUser, type TestUser } from '../attacker/fx';
import { assertInvariants, settle } from '../attacker/invariants';
import { startStack, type Stack } from '../attacker/stack';
import { startWorkers, type WorkerFleet } from '../attacker/worker-proc';
import { makeCrowd, waitForConnected } from '../attacker/world';

let ctx: WorkerContext;
let stack: Stack;
let fleet: WorkerFleet;
let pool: pg.Pool;
let offsetMs = 0;

beforeAll(async () => {
  ctx = await createWorkerContext();
  stack = await startStack(ctx, { apis: 3, env: { CLOCK_MODE: 'controlled', TEST_HOOKS: '1' } });
  fleet = await startWorkers(ctx, 3); // three copies compete for every job
  pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 4 });
}, 90_000);
afterAll(async () => {
  await fleet.close();
  await stack.close();
  await pool.end();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

/** Moves time on every api copy and every worker at once, through the shared test clock. */
const advance = async (ms: number): Promise<void> => {
  offsetMs += ms;
  const res = await createClient(stack.api(0).baseUrl).post('/api/test/clock/advance', { ms });
  expect(res.status).toBe(200);
  await waitFor(async () => (await pool.query("SELECT 1 FROM test_clock WHERE offset_ms = $1", [offsetMs])).rowCount === 1, { what: 'the clock row' });
};

const notificationsOf = async (userId: string, docId: string): Promise<number> =>
  (await pool.query("SELECT count(*)::int AS n FROM notifications WHERE recipient_id = $1 AND doc_id = $2 AND kind = 'mention'", [userId, docId])).rows[0]?.n ?? 0;
const jobsOpen = async (docId: string): Promise<number> =>
  (await pool.query("SELECT count(*)::int AS n FROM outbox WHERE kind = 'mention-notify' AND state <> 'done' AND payload->>'docId' = $1", [docId])).rows[0]?.n ?? 0;

const MENTION_DELAY_MS = 30_000;

const scene = async () => {
  const crowd = await makeCrowd(stack, pool, 4, { text: 'hello ' });
  const docId = crowd.world.pageId;
  const rae: TestUser = await registerUser(stack.api(0).baseUrl, { name: 'Rae' });
  await joinTeam(pool as never, crowd.world.owner, crowd.world.teamId, rae);
  await crowd.world.owner.client.put(`/api/pages/${docId}/shares/${rae.id}`, { role: 'viewer' });
  await Promise.all(crowd.peers.map((p) => waitForConnected(p)));
  await settle(pool, docId, crowd.peers);
  return { crowd, docId, rae, owner: crowd.world.owner };
};
const mention = (mid: string, rae: TestUser) => (d: Y.Doc) => {
  const b = requireBlock(d, 'b1');
  b.insert(b.length, [element('mention', { mid, userId: rae.id, label: 'Rae' })]);
};

describe('invariant 11: one mention, one notification', () => {
  it('stays silent for 30 seconds, then one notification, however many times the update repeats and however many workers run', async () => {
    const { crowd, docId, rae } = await scene();
    const mid = randomUUID();
    const author = crowd.peers[1];
    author?.editBlock(mention(mid, rae));
    await settle(pool, docId, crowd.peers);
    await waitFor(async () => (await jobsOpen(docId)) === 1, { what: 'the delayed mention job' });

    await advance(MENTION_DELAY_MS - 1000);
    await new Promise((r) => setTimeout(r, 600)); // the workers get several chances to (wrongly) act early
    expect(await notificationsOf(rae.id, docId)).toBe(0);

    // the same mention typed again by a second person (concurrent re-insertion) does not make a second job
    crowd.peers[2]?.editBlock(mention(mid, rae));
    await settle(pool, docId, crowd.peers);
    await advance(2000);
    await waitFor(async () => (await notificationsOf(rae.id, docId)) === 1, { what: 'the notification' });
    await waitFor(async () => (await jobsOpen(docId)) === 0, { what: 'jobs done' });
    expect(await notificationsOf(rae.id, docId)).toBe(1);
    await assertInvariants(pool, docId, crowd.peers);
    await Promise.all(crowd.peers.map((p) => p.close()));
  }, 120_000);

  it('a mention deleted within the 30 seconds is never delivered', async () => {
    const { crowd, docId, rae } = await scene();
    const mid = randomUUID();
    crowd.peers[1]?.editBlock(mention(mid, rae));
    await settle(pool, docId, crowd.peers);
    await advance(10_000);
    crowd.peers[1]?.editBlock((d) => {
      const b = requireBlock(d, 'b1');
      b.delete(b.length - 1, 1);
    });
    await settle(pool, docId, crowd.peers);
    await advance(MENTION_DELAY_MS);
    await waitFor(async () => (await jobsOpen(docId)) === 0, { what: 'the job to finish without sending' });
    expect(await notificationsOf(rae.id, docId)).toBe(0);
    await Promise.all(crowd.peers.map((p) => p.close()));
  }, 120_000);

  it('someone who lost access to the page before the 30 seconds are up gets nothing about it', async () => {
    const { crowd, docId, rae, owner } = await scene();
    crowd.peers[1]?.editBlock(mention(randomUUID(), rae));
    await settle(pool, docId, crowd.peers);
    expect((await owner.client.del(`/api/pages/${docId}/shares/${rae.id}`)).status).toBe(204);
    await advance(MENTION_DELAY_MS + 1000);
    await waitFor(async () => (await jobsOpen(docId)) === 0, { what: 'the job to finish without sending' });
    expect(await notificationsOf(rae.id, docId)).toBe(0);
    expect((await rae.client.get<unknown[]>('/api/notifications')).body.filter((n) => (n as { docId: string }).docId === docId)).toEqual([]);
    await Promise.all(crowd.peers.map((p) => p.close()));
  }, 120_000);
});
