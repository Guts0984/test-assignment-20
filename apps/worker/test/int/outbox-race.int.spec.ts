import { describe, expect, it } from 'vitest';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { appendBlock, block } from '@docs/shared/doc/build';
import { mkWorld, useDb } from '../../../../infra/db/test/helpers';
import { createWriter, makeDeps, manualClock, runJobs, T0 } from './helpers';
import { createRegistry } from '../../src/jobs/registry';

const db = useDb();

describe('a change that arrives while its job is already running', () => {
  it('is not swallowed as a duplicate: the job runs again and sees it', async () => {
    const w = await mkWorld(db.q);
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    const writer = await createWriter(db.pool, clock, w.pageId);
    const queue = () => enqueueOutbox(db.q, { kind: 'search-index', dedupeKey: w.pageId, payload: { docId: w.pageId }, runAfter: clock.now(), now: T0 });
    await writer.write(w.userId, () => appendBlock(writer.doc, block('a', 'first')));
    await queue();

    const real = createRegistry(d)['search-index'];
    let runs = 0;
    await runJobs(d, {
      'search-index': async (job) => {
        const result = await real?.(job);
        if (runs++ === 0) { // after the job read the document, before it is marked done
          await writer.write(w.userId, () => appendBlock(writer.doc, block('b', 'second')));
          await queue();
        }
        return result ?? { done: true };
      },
    });
    clock.advance(2000);
    await runJobs(d);
    const body = (await db.q.query<{ body_text: string }>('SELECT body_text FROM search_docs WHERE doc_id = $1', [w.pageId])).rows[0]?.body_text;
    expect(body).toContain('second');
    expect(runs).toBe(2); // it ran again at once: the request did not wait behind the running job
    expect((await db.q.query("SELECT 1 FROM outbox WHERE kind = 'search-index' AND state = 'pending'")).rowCount).toBe(0);
  });

  it('a repeated request before the job starts is still one run', async () => {
    const w = await mkWorld(db.q);
    const clock = manualClock();
    const d = makeDeps(db.pool, clock);
    for (let i = 0; i < 5; i++) await enqueueOutbox(db.q, { kind: 'search-index', dedupeKey: w.pageId, payload: { docId: w.pageId }, runAfter: T0, now: T0 });
    let runs = 0;
    await runJobs(d, { 'search-index': async () => { runs++; return { done: true }; } });
    expect(runs).toBe(1);
  });
});

describe('text Postgres cannot store', () => {
  it('does not stop a page from being indexed', async () => {
    const w = await mkWorld(db.q);
    const clock = manualClock();
    const writer = await createWriter(db.pool, clock, w.pageId);
    await writer.write(w.userId, () => appendBlock(writer.doc, block('a', 'find\u0000me \ud800 here')));
    await enqueueOutbox(db.q, { kind: 'search-index', dedupeKey: w.pageId, payload: { docId: w.pageId }, runAfter: T0, now: T0 });
    await runJobs(makeDeps(db.pool, clock));
    expect((await db.q.query<{ body_text: string }>('SELECT body_text FROM search_docs WHERE doc_id = $1', [w.pageId])).rows[0]?.body_text).toContain('find me');
  });
});
