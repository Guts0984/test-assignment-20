import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import { signedLinkSchema } from '@docs/shared/schemas/delivery';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import type { Storage } from '../../src/infra/storage';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient } from '../attacker/client';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';

const memoryStorage = (): Storage & { readonly objects: Map<string, Uint8Array> } => {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    ensureBucket: async () => undefined,
    put: async (k, b) => void objects.set(k, b),
    get: async (k) => objects.get(k) ?? new Uint8Array(),
  };
};

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-the-image')]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let ctx: WorkerContext;
let api: RunningApi;
const storage = memoryStorage();

beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx, {}, undefined, { storage });
});
afterAll(async () => {
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const pool = () => api.core.pool as unknown as Parameters<typeof joinTeam>[0];
const fail = (res: { status: number; body: unknown }, status: number, code: string) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorResponseSchema.parse(res.body).error.code).toBe(code);
};
const mate = async (w: World, role: 'viewer' | 'editor'): Promise<TestUser> => {
  const u = await registerUser(api.baseUrl, { name: role });
  await joinTeam(pool(), w.owner, w.teamId, u);
  await w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });
  return u;
};
const upload = (u: TestUser, pageId: string, body: Buffer, type = 'image/png') => u.client.post<{ id: string; mime: string; size: number }>(`/api/pages/${pageId}/files`, undefined, { rawBody: body, headers: { 'content-type': type } });

describe('image upload', () => {
  it('stores a real image and answers with its id, type and size', async () => {
    const w = await makeWorld(api.baseUrl);
    const res = await upload(w.owner, w.pageId, PNG);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ mime: 'image/png', size: PNG.length });
    expect([...storage.objects.keys()].some((k) => k === `files/${w.pageId}/${res.body.id}`)).toBe(true);
  });

  it('judges the bytes, not the header: SVG, HTML and a lying content type are all refused', async () => {
    const w = await makeWorld(api.baseUrl);
    fail(await upload(w.owner, w.pageId, SVG, 'image/svg+xml'), 415, 'UNSUPPORTED_MEDIA_TYPE');
    fail(await upload(w.owner, w.pageId, SVG, 'image/png'), 415, 'UNSUPPORTED_MEDIA_TYPE');
    fail(await upload(w.owner, w.pageId, Buffer.from('<html><script>1</script></html>'), 'image/jpeg'), 415, 'UNSUPPORTED_MEDIA_TYPE');
    fail(await upload(w.owner, w.pageId, PNG, 'image/jpeg'), 415, 'UNSUPPORTED_MEDIA_TYPE');
    fail(await upload(w.owner, w.pageId, PNG, 'application/json'), 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect([...storage.objects.keys()].filter((k) => k.startsWith(`files/${w.pageId}/`))).toHaveLength(0);
  });

  it('refuses an oversized body (413) without storing anything, and an empty one', async () => {
    const w = await makeWorld(api.baseUrl);
    const big = Buffer.concat([PNG, Buffer.alloc(api.core.env.UPLOAD_MAX_BYTES)]);
    fail(await upload(w.owner, w.pageId, big), 413, 'PAYLOAD_TOO_LARGE');
    fail(await upload(w.owner, w.pageId, Buffer.alloc(0)), 400, 'VALIDATION_FAILED');
  });

  it('needs editor rights; a viewer, a stranger and an anonymous caller cannot upload', async () => {
    const w = await makeWorld(api.baseUrl);
    const viewer = await mate(w, 'viewer');
    const stranger = await registerUser(api.baseUrl);
    fail(await upload(viewer, w.pageId, PNG), 403, 'FORBIDDEN');
    fail(await upload(stranger, w.pageId, PNG), 404, 'NOT_FOUND');
    fail(await createClient(api.baseUrl).post(`/api/pages/${w.pageId}/files`, undefined, { rawBody: PNG, headers: { 'content-type': 'image/png' } }), 401, 'UNAUTHENTICATED');
  });
});

describe('signed links', () => {
  const uploaded = async (w: World) => (await upload(w.owner, w.pageId, PNG)).body.id;

  it('a viewer gets a link that serves the image safely, without any token', async () => {
    const w = await makeWorld(api.baseUrl);
    const viewer = await mate(w, 'viewer');
    const fileId = await uploaded(w);
    const link = await viewer.client.post<unknown>(`/api/pages/${w.pageId}/files/${fileId}/link`);
    expect(link.status).toBe(200);
    const parsed = signedLinkSchema.parse(link.body);
    const got = await createClient(api.baseUrl).get<string>(parsed.url);
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(String(got.headers['content-security-policy'])).toContain('sandbox');
  });

  it('a stranger cannot get a link, and a file id from another page is not found', async () => {
    const w = await makeWorld(api.baseUrl);
    const other = await makeWorld(api.baseUrl);
    const fileId = await uploaded(w);
    const stranger = await registerUser(api.baseUrl);
    fail(await stranger.client.post(`/api/pages/${w.pageId}/files/${fileId}/link`), 404, 'NOT_FOUND');
    fail(await other.owner.client.post(`/api/pages/${other.pageId}/files/${fileId}/link`), 404, 'NOT_FOUND');
  });

  it('the link stops working when it expires, when it is altered, and the moment access is revoked', async () => {
    const w = await makeWorld(api.baseUrl);
    const viewer = await mate(w, 'viewer');
    const fileId = await uploaded(w);
    const url = signedLinkSchema.parse((await viewer.client.post(`/api/pages/${w.pageId}/files/${fileId}/link`)).body).url;
    const anon = createClient(api.baseUrl);
    expect((await anon.get(url)).status).toBe(200);

    const [body = '', sig = ''] = url.split('/').pop()?.split('.') ?? [];
    for (const forged of [`${body}.${sig.slice(0, -2)}AA`, `${body}x.${sig}`, `${body}`, `${body}.${sig}.${sig}`, 'garbage']) {
      fail(await anon.get(`/api/files/signed/${forged}`), 404, 'NOT_FOUND');
    }

    await w.owner.client.del(`/api/pages/${w.pageId}/shares/${viewer.id}`);
    fail(await anon.get(url), 404, 'NOT_FOUND'); // access is checked again at serve time

    await w.owner.client.put(`/api/pages/${w.pageId}/shares/${viewer.id}`, { role: 'viewer' });
    expect((await anon.get(url)).status).toBe(200);
    api.core.offsetClock?.advance((api.core.env.SIGNED_LINK_TTL_SEC + 1) * 1000);
    try {
      fail(await anon.get(url), 404, 'NOT_FOUND');
    } finally {
      api.core.offsetClock?.advance(-(api.core.env.SIGNED_LINK_TTL_SEC + 1) * 1000);
    }
  });
});

describe('export', () => {
  it('is created for a reader, processed in the background, and delivered as an attachment through a signed link', async () => {
    const w = await makeWorld(api.baseUrl);
    const created = await w.owner.client.post<{ id: string; state: string; link: unknown }>(`/api/pages/${w.pageId}/exports`, { format: 'md' });
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ state: 'pending', link: null });
    const job = await api.core.pool.query("SELECT payload FROM outbox WHERE kind = 'export' AND dedupe_key = $1", [created.body.id]);
    expect(job.rowCount).toBe(1);

    // the worker's part (covered in apps/worker): the file exists and the row is marked ready
    const key = `exports/${created.body.id}.md`;
    await storage.put(key, new TextEncoder().encode('# Doc\n'), 'text/markdown');
    await api.core.pool.query("UPDATE exports SET state = 'ready', file_key = $2 WHERE id = $1", [created.body.id, key]);

    const state = await w.owner.client.get<{ state: string; link: { url: string } }>(`/api/pages/${w.pageId}/exports/${created.body.id}`);
    expect(state.body.state).toBe('ready');
    const file = await createClient(api.baseUrl).get<string>(state.body.link.url);
    expect(file.status).toBe(200);
    expect(String(file.headers['content-disposition'])).toMatch(/^attachment; filename="Doc\.md"$/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.body).toBe('# Doc\n');
  });

  it('is private to whoever asked for it, and refused to people without access to the page', async () => {
    const w = await makeWorld(api.baseUrl);
    const viewer = await mate(w, 'viewer');
    const stranger = await registerUser(api.baseUrl);
    fail(await stranger.client.post(`/api/pages/${w.pageId}/exports`, { format: 'md' }), 404, 'NOT_FOUND');
    const mine = await viewer.client.post<{ id: string }>(`/api/pages/${w.pageId}/exports`, { format: 'pdf' });
    expect(mine.status).toBe(202);
    fail(await w.owner.client.get(`/api/pages/${w.pageId}/exports/${mine.body.id}`), 404, 'NOT_FOUND');
    fail(await viewer.client.post(`/api/pages/${w.pageId}/exports`, { format: 'docx' }), 400, 'VALIDATION_FAILED');
  });

  it('a ready export cannot be downloaded once the person lost access', async () => {
    const w = await makeWorld(api.baseUrl);
    const viewer = await mate(w, 'viewer');
    const made = await viewer.client.post<{ id: string }>(`/api/pages/${w.pageId}/exports`, { format: 'md' });
    await storage.put(`exports/${made.body.id}.md`, new TextEncoder().encode('secret'), 'text/markdown');
    await api.core.pool.query("UPDATE exports SET state = 'ready', file_key = $2 WHERE id = $1", [made.body.id, `exports/${made.body.id}.md`]);
    const url = (await viewer.client.get<{ link: { url: string } }>(`/api/pages/${w.pageId}/exports/${made.body.id}`)).body.link.url;
    await w.owner.client.del(`/api/pages/${w.pageId}/shares/${viewer.id}`);
    fail(await createClient(api.baseUrl).get(url), 404, 'NOT_FOUND');
  });
});

describe('search', () => {
  it('finds a page by its title, only for people who can read it', async () => {
    const w = await makeWorld(api.baseUrl);
    const word = `zephyr${randomUUID().slice(0, 8)}`;
    await w.owner.client.patch(`/api/pages/${w.pageId}`, { title: `Notes about ${word}` });
    await api.core.pool.query("UPDATE outbox SET run_after = now() - interval '1 hour' WHERE kind = 'search-index'");
    await api.core.pool.query(
      `INSERT INTO search_docs (doc_id, team_id, title, body_text, indexed_seq) VALUES ($1, $2, $3, '', 0)
       ON CONFLICT (doc_id) DO UPDATE SET title = EXCLUDED.title`,
      [w.pageId, w.teamId, `Notes about ${word}`],
    );
    const stranger = await registerUser(api.baseUrl);
    const mine = await w.owner.client.get<{ docId: string }[]>(`/api/search?q=${word}`);
    expect(mine.body.map((h) => h.docId)).toEqual([w.pageId]);
    expect((await stranger.client.get<unknown[]>(`/api/search?q=${word}`)).body).toEqual([]);
    fail(await w.owner.client.get('/api/search?q='), 400, 'VALIDATION_FAILED');
    fail(await createClient(api.baseUrl).get(`/api/search?q=${word}`), 401, 'UNAUTHENTICATED');
  });

  it('a new page and a title change both queue an index job', async () => {
    const w = await makeWorld(api.baseUrl);
    const jobs = async () => (await api.core.pool.query("SELECT 1 FROM outbox WHERE kind = 'search-index' AND dedupe_key = $1 AND state = 'pending'", [w.pageId])).rowCount;
    expect(await jobs()).toBe(1);
    await api.core.pool.query("DELETE FROM outbox WHERE kind = 'search-index' AND dedupe_key = $1", [w.pageId]);
    await w.owner.client.patch(`/api/pages/${w.pageId}`, { title: 'Renamed' });
    expect(await jobs()).toBe(1);
  });
});

describe('notifications', () => {
  it('lists only the caller’s own, counts the unread ones and marks them read', async () => {
    const w = await makeWorld(api.baseUrl);
    const other = await registerUser(api.baseUrl);
    for (const [who, key] of [[w.owner.id, 'a'], [w.owner.id, 'b'], [other.id, 'c']] as const) {
      await api.core.pool.query(`INSERT INTO notifications (recipient_id, doc_id, kind, dedupe_key, payload, created_at) VALUES ($1, $2, 'reply', $3, '{}'::jsonb, now())`, [who, w.pageId, key]);
    }
    const list = await w.owner.client.get<{ id: string; read: boolean }[]>('/api/notifications');
    expect(list.body).toHaveLength(2);
    expect((await w.owner.client.get<{ count: number }>('/api/notifications/unread-count')).body.count).toBe(2);

    const theirs = (await other.client.get<{ id: string }[]>('/api/notifications')).body[0]?.id ?? '';
    expect((await w.owner.client.post(`/api/notifications/${theirs}/read`)).status).toBe(204); // matches nothing of mine
    expect((await other.client.get<{ count: number }>('/api/notifications/unread-count')).body.count).toBe(1);

    expect((await w.owner.client.post(`/api/notifications/${list.body[0]?.id}/read`)).status).toBe(204);
    expect((await w.owner.client.get<{ count: number }>('/api/notifications/unread-count')).body.count).toBe(1);
    expect((await w.owner.client.post('/api/notifications/read-all')).status).toBe(204);
    expect((await w.owner.client.get<{ count: number }>('/api/notifications/unread-count')).body.count).toBe(0);
    fail(await w.owner.client.post('/api/notifications/not-an-id/read'), 400, 'VALIDATION_FAILED');
  });
});

let adminUser: Promise<TestUser> | undefined;
/** The allow-listed email can register only once per database, so every admin test shares one account. */
const admin = (): Promise<TestUser> => (adminUser ??= registerUser(api.baseUrl, { email: 'admin@example.test' }));

describe('admin', () => {
  it('is for service admins only: everyone else gets 403 (or 401 without a token) on every route', async () => {
    const user = await registerUser(api.baseUrl);
    const routes = ['/api/admin/leases', '/api/admin/lease-events', '/api/admin/instances', '/api/admin/rejected-updates', '/api/admin/failed-jobs'];
    for (const r of routes) {
      fail(await user.client.get(r), 403, 'FORBIDDEN');
      fail(await createClient(api.baseUrl).get(r), 401, 'UNAUTHENTICATED');
    }
    fail(await user.client.post('/api/admin/failed-jobs/1/retry'), 403, 'FORBIDDEN');
    fail(await user.client.post(`/api/admin/docs/${randomUUID()}/move`, { target: 'x' }), 403, 'FORBIDDEN');
  });

  it('lists failed jobs and retries one; an unknown id is a 404', async () => {
    const root = await admin();
    const ins = await api.core.pool.query<{ id: number }>(
      "INSERT INTO outbox (kind, dedupe_key, payload, state, run_after, attempts, last_error, created_at) VALUES ('export', $1, '{}'::jsonb, 'failed', now(), 5, 'boom', now()) RETURNING id",
      [randomUUID()],
    );
    const id = ins.rows[0]?.id ?? 0;
    const failed = await root.client.get<{ id: number; lastError: string }[]>('/api/admin/failed-jobs');
    expect(failed.body.find((j) => j.id === id)).toMatchObject({ kind: 'export', lastError: 'boom', attempts: 5 });
    expect((await root.client.post(`/api/admin/failed-jobs/${id}/retry`)).status).toBe(204);
    expect((await api.core.pool.query('SELECT state FROM outbox WHERE id = $1', [id])).rows[0]).toEqual({ state: 'pending' });
    fail(await root.client.post(`/api/admin/failed-jobs/${id}/retry`), 404, 'NOT_FOUND');
  });

  it('shows live api copies and refuses to move a document to a copy that does not exist', async () => {
    const root = await admin();
    const instances = await root.client.get<{ id: string; live: boolean }[]>('/api/admin/instances');
    expect(instances.body.some((i) => i.live)).toBe(true);
    const w = await makeWorld(api.baseUrl);
    fail(await root.client.post(`/api/admin/docs/${w.pageId}/move`, { target: 'no-such-copy' }), 400, 'VALIDATION_FAILED');
  });
});

describe('test hooks', () => {
  it('move the shared clock and expose the server document (only because TEST_HOOKS=1)', async () => {
    const c = createClient(api.baseUrl);
    const before = (await c.post<{ offsetMs: number }>('/api/test/clock/advance', { ms: 1000 })).body.offsetMs;
    const back = (await c.post<{ offsetMs: number }>('/api/test/clock/advance', { ms: -1000 })).body.offsetMs;
    expect(before - back).toBe(1000);
    fail(await c.post('/api/test/clock/advance', { ms: 'soon' }), 400, 'VALIDATION_FAILED');
    const w = await makeWorld(api.baseUrl);
    expect((await c.get<{ headSeq: number }>(`/api/test/doc/${w.pageId}`)).body.headSeq).toBe(0);
  });
});
