import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import { appendBlock, block } from '@docs/shared/doc/build';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { createClient, type Client, type Res } from '../attacker/client';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { openDoc } from '../attacker/raw';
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

const notFound = (res: Res, what: string) => {
  expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBe(404);
  expect(errorResponseSchema.parse(res.body).error.code, what).toBe('NOT_FOUND');
};

/** Everything a person could try to read or do on a page by id. All of it must look exactly like "no such page". */
const probes = (c: Client, pageId: string, versionId: string, threadId: string): readonly (readonly [string, () => Promise<Res>])[] => [
  ['page', () => c.get(`/api/pages/${pageId}`)],
  ['content', () => c.get(`/api/pages/${pageId}/content`)],
  ['shares', () => c.get(`/api/pages/${pageId}/shares`)],
  ['comments', () => c.get(`/api/pages/${pageId}/comments`)],
  ['comment create', () => c.post(`/api/pages/${pageId}/comments`, { anchor: { start: 'AA==', end: 'AA==' }, quote: 'x', body: 'hi' })],
  ['reply', () => c.post(`/api/pages/${pageId}/comments/${threadId}/replies`, { body: 'hi' })],
  ['versions', () => c.get(`/api/pages/${pageId}/versions`)],
  ['version content', () => c.get(`/api/pages/${pageId}/versions/${versionId}/content`)],
  ['version diff', () => c.get(`/api/pages/${pageId}/versions/diff?from=${versionId}&to=${versionId}`)],
  ['restore', () => c.post(`/api/pages/${pageId}/versions/${versionId}/restore`)],
  ['authorship', () => c.get(`/api/pages/${pageId}/authorship`)],
  ['suggestions', () => c.get(`/api/pages/${pageId}/suggestions`)],
  ['protections', () => c.get(`/api/pages/${pageId}/protections`)],
  ['export md', () => c.post(`/api/pages/${pageId}/exports`, { format: 'md' })],
  ['export pdf', () => c.post(`/api/pages/${pageId}/exports`, { format: 'pdf' })],
  ['upload', () => c.post(`/api/pages/${pageId}/files`, undefined, { rawBody: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]), headers: { 'content-type': 'image/png' } })],
  ['file link', () => c.post(`/api/pages/${pageId}/files/${randomUUID()}/link`)],
  ['public link', () => c.post(`/api/pages/${pageId}/public-link`)],
  ['move', () => c.post(`/api/pages/${pageId}/move`, { parentId: null, position: 0 })],
  ['delete', () => c.del(`/api/pages/${pageId}`)],
];

const withContent = async () => {
  const w: World = await makeWorld(stack.api(0).baseUrl);
  const text = `zebra${randomUUID().slice(0, 8)}`;
  const doc = await openDoc(stack.api(1).baseUrl, w.owner.token, w.pageId);
  await doc.edit(() => appendBlock(doc.doc, block('b1', `secret ${text}`)));
  doc.close();
  const version = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, { label: 'v1' });
  const thread = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/comments`, { anchor: { start: 'AA==', end: 'AA==' }, quote: 'x', body: 'private' });
  await pool.query("INSERT INTO search_docs (doc_id, team_id, title, body_text, indexed_seq) VALUES ($1, $2, 'Doc', $3, 1) ON CONFLICT (doc_id) DO UPDATE SET body_text = EXCLUDED.body_text", [w.pageId, w.teamId, `secret ${text}`]);
  return { w, text, versionId: version.body.id ?? randomUUID(), threadId: thread.body.id ?? randomUUID() };
};

describe('invariant 12: permissions hold in every endpoint and in the sockets', () => {
  it('a stranger and a teammate with no share reach nothing of someone else’s page: by id, search, export, history, comments or socket', async () => {
    const { w, text, versionId, threadId } = await withContent();
    const stranger = await registerUser(stack.api(2).baseUrl);
    const teammate = await registerUser(stack.api(2).baseUrl);
    await joinTeam(pool as never, w.owner, w.teamId, teammate);

    for (const who of [stranger, teammate]) {
      for (const api of stack.apis) {
        const c = createClient(api.baseUrl, { token: who.token });
        for (const [what, run] of probes(c, w.pageId, versionId, threadId)) notFound(await run(), what);
        expect((await c.get<unknown[]>(`/api/search?q=${text}`)).body, 'search').toEqual([]);
        await expect(openDoc(api.baseUrl, who.token, w.pageId)).rejects.toThrow(/join refused: (NOT_FOUND|FORBIDDEN)/);
      }
    }
    // the owner still sees all of it, so the probes above are not failing for some unrelated reason
    expect((await w.owner.client.get<unknown[]>(`/api/search?q=${text}`)).body).toHaveLength(1);
    expect((await w.owner.client.get(`/api/pages/${w.pageId}/versions`)).status).toBe(200);
  });

  it('a person removed from a page is treated exactly like a stranger from then on', async () => {
    const { w, text, versionId, threadId } = await withContent();
    const member: TestUser = await registerUser(stack.api(0).baseUrl);
    await joinTeam(pool as never, w.owner, w.teamId, member);
    await w.owner.client.put(`/api/pages/${w.pageId}/shares/${member.id}`, { role: 'editor' });
    expect((await member.client.get(`/api/pages/${w.pageId}/content`)).status).toBe(200);
    expect((await member.client.get<unknown[]>(`/api/search?q=${text}`)).body).toHaveLength(1);
    expect((await w.owner.client.del(`/api/pages/${w.pageId}/shares/${member.id}`)).status).toBe(204);
    for (const api of stack.apis) {
      const c = createClient(api.baseUrl, { token: member.token });
      for (const [what, run] of probes(c, w.pageId, versionId, threadId)) notFound(await run(), what);
      expect((await c.get<unknown[]>(`/api/search?q=${text}`)).body).toEqual([]);
    }
  });

  it('a public link opens exactly one page: not its children, not its neighbours, and not as a login', async () => {
    const w = await makeWorld(stack.api(0).baseUrl);
    const child = await w.owner.client.post<{ id: string }>(`/api/teams/${w.teamId}/pages`, { title: 'Child', parentId: w.pageId });
    const sibling = await w.owner.client.post<{ id: string }>(`/api/teams/${w.teamId}/pages`, { title: 'Sibling' });
    const link = await w.owner.client.post<{ token: string }>(`/api/pages/${w.pageId}/public-link`);
    expect(link.status).toBe(201);
    const anon = createClient(stack.api(1).baseUrl);
    const open = await anon.get<{ content: unknown[]; id?: string }>(`/api/public/${link.body.token}`);
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toContain(child.body.id);
    expect(JSON.stringify(open.body)).not.toContain(sibling.body.id);
    for (const id of [child.body.id, sibling.body.id, w.pageId]) {
      expect((await anon.get(`/api/pages/${id}/content`)).status).toBe(401);
      expect((await anon.get(`/api/pages/${id}/content`, { token: link.body.token })).status).toBe(401); // the link is not a bearer token
      expect((await anon.get(`/api/public/${id}`)).status).toBe(404); // a page id is not a link token
    }
    expect((await anon.post(`/api/pages/${w.pageId}/comments`, { anchor: { start: 'AA==', end: 'AA==' }, quote: 'x', body: 'hi' })).status).toBe(401);
    await expect(openDoc(stack.api(0).baseUrl, link.body.token, w.pageId)).rejects.toThrow();
    expect((await w.owner.client.del(`/api/pages/${w.pageId}/public-link`)).status).toBe(204);
    expect((await anon.get(`/api/public/${link.body.token}`)).status).toBe(404);
  });
});
