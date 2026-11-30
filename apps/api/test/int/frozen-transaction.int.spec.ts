import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { withTransaction } from '@docs/db/queryable';
import { acquireLease, lockLease } from '@docs/db/sql/lease';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { startApi, type RunningApi } from '../attacker/app';
import { makeWorld } from '../attacker/fx';
import { openDoc } from '../attacker/raw';
import { appendBlock, block } from '@docs/shared/doc/build';
import { createPgPool } from '../../src/infra/clients';

let ctx: WorkerContext;
let api: RunningApi;
let frozen: Pool;
beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx);
  frozen = createPgPool({ ...api.core.env, PG_POOL_MAX: 2 }); // the connections of a copy that is about to freeze
});
afterAll(async () => {
  await frozen.end();
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

/** A copy frozen (docker pause) between two statements of a write transaction: its locks are still held in Postgres. */
const freezeInsideWrite = async (docId: string): Promise<unknown> => {
  await acquireLease(frozen, { docId, me: 'frozen', addr: 'frozen:1', now: new Date(Date.now() - 60_000), ttlMs: 3000, reason: 'acquire' }); // expired long ago
  let isLocked = (): void => undefined;
  const locked = new Promise<void>((r) => (isLocked = r));
  const thaw = new Promise<void>((r) => setTimeout(r, 8000)); // it wakes up much later
  const done = withTransaction(frozen, async (q) => {
    await lockLease(q, docId);
    isLocked();
    await thaw;
    await q.query('SELECT 1');
  }).then(() => 'committed', (e: unknown) => e);
  await locked;
  return done;
};

describe('a copy frozen in the middle of a write transaction', () => {
  it('cannot keep the document locked: another copy takes over in under 5 seconds and its own transaction is dead', async () => {
    const w = await makeWorld(api.baseUrl);
    const started = Date.now();
    let outcome: unknown = 'still open';
    const locked = freezeInsideWrite(w.pageId).then((x) => (outcome = x));
    await waitFor(async () => (await api.core.pool.query("SELECT 1 FROM pg_stat_activity WHERE state = 'idle in transaction' AND datname = current_database()")).rowCount !== 0 || undefined, { what: 'the frozen transaction' });

    const doc = await openDoc(api.baseUrl, w.owner.token, w.pageId);
    const acked = await waitFor(async () => {
      const r = await doc.edit(() => appendBlock(doc.doc, block(`b${Date.now()}`, 'x'))).catch(() => undefined);
      return r?.ack.status === 'acked' || undefined;
    }, { timeoutMs: 20_000, intervalMs: 200, what: 'an edit accepted by another copy' });
    expect(acked).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
    await locked;
    expect(outcome).toBeInstanceOf(Error); // it woke up to a dead transaction: nothing it had started can commit
    doc.close();
  }, 40_000);

  it('a database connection that is cut never crashes the copy', async () => {
    await api.core.pool.query('SELECT 1');
    await frozen.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()');
    const w = await waitFor(() => makeWorld(api.baseUrl).catch(() => undefined), { what: 'the api answering again' });
    expect(w.pageId).toBeTruthy();
  });
});
