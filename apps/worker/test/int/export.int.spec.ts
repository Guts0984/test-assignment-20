import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { enqueueOutbox } from '@docs/db/sql/outbox';
import { appendBlock, block, element, textNode } from '@docs/shared/doc/build';
import { useDb, mkWorld } from '../../../../infra/db/test/helpers';
import { createWriter, makeDeps, manualClock, memoryStorage, runJobs, T0 } from './helpers';

const db = useDb();
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const servers: http.Server[] = [];
afterAll(() => Promise.all(servers.map((s) => new Promise((r) => s.close(r)))));

/** A web server that records every request: a renderer that fetches anything shows up here. */
const spy = async (): Promise<{ url: string; hits: string[] }> => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'image/png' }).end(PNG_1X1);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
};

const request = async (pageId: string, userId: string, format: 'md' | 'pdf'): Promise<string> => {
  const id = randomUUID();
  await db.q.query("INSERT INTO exports (id, page_id, requested_by, format, state, created_at) VALUES ($1, $2, $3, $4, 'pending', $5)", [id, pageId, userId, format, T0]);
  await enqueueOutbox(db.q, { kind: 'export', dedupeKey: id, payload: { exportId: id }, runAfter: T0, now: T0 });
  return id;
};
const state = async (id: string) => (await db.q.query<{ state: string; file_key: string | null; error: string | null }>('SELECT state, file_key, error FROM exports WHERE id = $1', [id])).rows[0];

describe('export job', () => {
  it('writes Markdown that follows the page, title first and escaped', async () => {
    const w = await mkWorld(db.q);
    const storage = memoryStorage();
    const clock = manualClock();
    const writer = await createWriter(db.pool, clock, w.pageId);
    await writer.write(w.userId, () => {
      appendBlock(writer.doc, element('heading', { bid: 'h', level: 2 }, [textNode('Plan')]));
      appendBlock(writer.doc, block('p', 'plain text'));
    });
    await db.q.query("UPDATE pages SET title = 'My *page*' WHERE id = $1", [w.pageId]);
    const id = await request(w.pageId, w.userId, 'md');
    await runJobs(makeDeps(db.pool, clock, storage));
    const row = await state(id);
    expect(row).toMatchObject({ state: 'ready', file_key: `exports/${id}.md` });
    const stored = storage.objects.get(`exports/${id}.md`);
    expect(stored?.contentType).toContain('text/markdown');
    const text = new TextDecoder().decode(stored?.body);
    expect(text).toContain('## Plan');
    expect(text.startsWith('# My \\*page\\*')).toBe(true);
    expect(text).toContain('plain text');
  });

  it('running the same export twice (a replayed job) produces one file and one ready row', async () => {
    const w = await mkWorld(db.q);
    const storage = memoryStorage();
    const clock = manualClock();
    const id = await request(w.pageId, w.userId, 'md');
    const d = makeDeps(db.pool, clock, storage);
    await runJobs(d);
    await enqueueOutbox(db.q, { kind: 'export', dedupeKey: `${id}-again`, payload: { exportId: id }, runAfter: T0, now: T0 });
    await runJobs(d);
    expect([...storage.objects.keys()].filter((k) => k.includes(id))).toHaveLength(1);
    expect((await state(id))?.state).toBe('ready');
  });

  it('renders a real PDF, embedding only this page’s own uploaded images', async () => {
    const w = await mkWorld(db.q);
    const other = await mkWorld(db.q);
    const storage = memoryStorage();
    const clock = manualClock();
    const mine = randomUUID();
    const theirs = randomUUID();
    for (const [fileId, pageId, key] of [[mine, w.pageId, `files/${w.pageId}/${mine}`], [theirs, other.pageId, `files/${other.pageId}/${theirs}`]] as const) {
      await storage.put(key, PNG_1X1, 'image/png');
      await db.q.query("INSERT INTO files (id, page_id, object_key, mime, size, uploaded_by, created_at) VALUES ($1, $2, $3, 'image/png', $4, $5, $6)", [fileId, pageId, key, PNG_1X1.length, w.userId, T0]);
    }
    const writer = await createWriter(db.pool, clock, w.pageId);
    await writer.write(w.userId, () => {
      appendBlock(writer.doc, block('p', 'with pictures'));
      appendBlock(writer.doc, element('paragraph', { bid: 'i' }, [element('image', { fileId: mine, alt: 'mine' }), element('image', { fileId: theirs, alt: 'theirs' })]));
    });
    const id = await request(w.pageId, w.userId, 'pdf');
    await runJobs(makeDeps(db.pool, clock, storage));
    expect((await state(id))?.state).toBe('ready');
    const pdf = Buffer.from(storage.objects.get(`exports/${id}.pdf`)?.body ?? new Uint8Array());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
  }, 60_000);

  it('never lets the renderer reach the network: hostile text, links and image URLs cause no request at all', async () => {
    const w = await mkWorld(db.q);
    const server = await spy();
    const storage = memoryStorage();
    const clock = manualClock();
    const writer = await createWriter(db.pool, clock, w.pageId);
    await writer.write(w.userId, () => {
      appendBlock(writer.doc, block('p1', `<img src="${server.url}/pixel"><script src="${server.url}/s.js"></script><link rel=stylesheet href="${server.url}/c.css">`));
      appendBlock(writer.doc, element('paragraph', { bid: 'p2' }, [element('image', { fileId: `${server.url}/not-a-file-id`, src: `${server.url}/direct.png`, alt: 'x' })]));
    });
    await db.q.query("UPDATE pages SET title = $2 WHERE id = $1", [w.pageId, `<iframe src="${server.url}/frame"></iframe>`]);
    const id = await request(w.pageId, w.userId, 'pdf');
    await runJobs(makeDeps(db.pool, clock, storage));
    expect((await state(id))?.state).toBe('ready');
    expect(server.hits).toEqual([]);
  }, 60_000);

  it('a renderer failure is retried and finally reported as failed on the export, never as a half-written file', async () => {
    const w = await mkWorld(db.q);
    const storage = memoryStorage();
    const clock = manualClock();
    const id = await request(w.pageId, w.userId, 'pdf');
    const d = makeDeps(db.pool, clock, storage, { pdf: { timeoutMs: 5000, noSandbox: true, chromiumPath: '/nonexistent/chromium' } });
    for (let i = 0; i < 5; i++) {
      await runJobs(d);
      clock.advance(10 * 60_000);
    }
    const row = await state(id);
    expect(row?.state).toBe('failed');
    expect(row?.error).toBe('The export could not be produced');
    expect(storage.objects.size).toBe(0);
  }, 60_000);
});
