import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import type { Page } from '@docs/shared/schemas/page';
import { appendBlock, block } from '@docs/shared/doc/build';
import { waitFor } from '@docs/testkit/wait';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient } from '../attacker/client';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { openDoc } from '../attacker/raw';

let ctx: WorkerContext;
let api: RunningApi; // the real realtime layer: removal must cut live sockets

beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx);
});
afterAll(async () => {
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const expectError = (res: { status: number; body: unknown }, status: number, code: string) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(errorResponseSchema.parse(res.body).error.code).toBe(code);
};
const mate = async (w: World, name = 'Mate'): Promise<TestUser> => {
  const u = await registerUser(api.baseUrl, { name });
  await joinTeam(api.core.pool as never, w.owner, w.teamId, u);
  return u;
};
const remove = (who: TestUser, w: World, userId: string) => who.client.del(`/api/teams/${w.teamId}/members/${userId}`);
const aclVersion = async (pageId: string) => (await api.core.pool.query<{ acl_version: number }>('SELECT acl_version FROM pages WHERE id = $1', [pageId])).rows[0]?.acl_version ?? -1;

describe('removing a team member', () => {
  it('takes away membership, shares and live sockets before it answers, and hands their pages to the team owner', async () => {
    const w = await makeWorld(api.baseUrl);
    const m = await mate(w);
    const bystander = await mate(w, 'By');
    await w.owner.client.put(`/api/pages/${w.pageId}/shares/${m.id}`, { role: 'editor' });
    const own = (await m.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'Mine' })).body.id;
    await m.client.put(`/api/pages/${own}/shares/${bystander.id}`, { role: 'editor' });
    await m.client.put(`/api/pages/${own}/shares/${w.owner.id}`, { role: 'viewer' });
    const link = (await m.client.post<{ token: string }>(`/api/pages/${own}/public-link`)).body.token;
    const before = { shared: await aclVersion(w.pageId), own: await aclVersion(own) };
    const live = await openDoc(api.baseUrl, m.token, w.pageId);
    const liveOwn = await openDoc(api.baseUrl, m.token, own);
    const [ownerTab, watcher] = [await openDoc(api.baseUrl, w.owner.token, w.pageId), await openDoc(api.baseUrl, w.owner.token, w.pageId)];

    expect((await remove(w.owner, w, m.id)).status).toBe(204);

    const late = [await live.edit(() => appendBlock(live.doc, block('z1', 'late'))), await liveOwn.edit(() => appendBlock(liveOwn.doc, block('z2', 'late')))];
    expect(late.map((r) => r.ack.status)).not.toContain('acked');
    const heard = live.received.length;
    await ownerTab.edit(() => appendBlock(ownerTab.doc, block('o1', 'for members only')));
    await waitFor(async () => watcher.received.length > 0 || undefined, { what: 'the owner’s other tab' });
    expect(live.received.length).toBe(heard); // their socket is out of the room on every copy
    for (const url of [`/api/pages/${w.pageId}`, `/api/pages/${own}`, `/api/teams/${w.teamId}/members`, `/api/teams/${w.teamId}/pages`]) expectError(await m.client.get(url), 404, 'NOT_FOUND');
    await expect(openDoc(api.baseUrl, m.token, own)).rejects.toThrow(/join refused/);
    expect((await m.client.get<{ id: string }[]>('/api/teams')).body.map((t) => t.id)).not.toContain(w.teamId);
    expect((await createClient(api.baseUrl).get(`/api/public/${link}`)).status).toBe(404); // a link they know must not be a way back in

    const page = (await w.owner.client.get<Page>(`/api/pages/${own}`)).body;
    expect([page.ownerId, page.role]).toEqual([w.owner.id, 'owner']);
    expect((await bystander.client.get<Page>(`/api/pages/${own}`)).body.role).toBe('editor'); // other people keep what they had
    expect(await aclVersion(w.pageId)).toBeGreaterThan(before.shared);
    expect(await aclVersion(own)).toBeGreaterThan(before.own);
    const shares = await api.core.pool.query('SELECT 1 FROM page_access a JOIN pages p ON p.id = a.page_id WHERE p.team_id = $1 AND a.user_id = ANY($2::uuid[])', [w.teamId, [m.id, w.owner.id]]);
    expect(shares.rowCount).toBe(0); // nor does the new owner keep a share next to ownership
    for (const s of [live, liveOwn, ownerTab, watcher]) s.close();
  });

  it('leaves the person’s other teams alone', async () => {
    const [w, other] = [await makeWorld(api.baseUrl), await makeWorld(api.baseUrl)];
    const m = await mate(w);
    await joinTeam(api.core.pool as never, other.owner, other.teamId, m);
    await other.owner.client.put(`/api/pages/${other.pageId}/shares/${m.id}`, { role: 'editor' });
    const own = (await m.client.post<Page>(`/api/teams/${other.teamId}/pages`, { title: 'Elsewhere' })).body.id;
    expect((await remove(w.owner, w, m.id)).status).toBe(204);
    expect((await m.client.get<Page>(`/api/pages/${other.pageId}`)).body.role).toBe('editor');
    expect((await m.client.get<Page>(`/api/pages/${own}`)).body.role).toBe('owner');
  });

  it('trashed pages of the person go to the team owner too, and can still be restored', async () => {
    const w = await makeWorld(api.baseUrl);
    const m = await mate(w);
    const own = (await m.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'Binned' })).body.id;
    await m.client.del(`/api/pages/${own}`);
    expect((await remove(w.owner, w, m.id)).status).toBe(204);
    expect((await w.owner.client.post(`/api/pages/${own}/restore`)).status).toBe(200);
  });

  it('who may do it: the owner removes others, a member only themself, the owner never leaves', async () => {
    const w = await makeWorld(api.baseUrl);
    const [a, b] = [await mate(w, 'A'), await mate(w, 'B')];
    const stranger = await makeWorld(api.baseUrl);
    expectError(await remove(a, w, b.id), 403, 'FORBIDDEN');
    expectError(await remove(a, w, w.owner.id), 403, 'FORBIDDEN');
    expectError(await remove(w.owner, w, w.owner.id), 403, 'FORBIDDEN');
    expectError(await remove(stranger.owner, w, a.id), 404, 'NOT_FOUND'); // the team does not exist for outsiders
    expectError(await w.owner.client.del(`/api/teams/${stranger.teamId}/members/${stranger.owner.id}`), 404, 'NOT_FOUND');
    expectError(await remove(w.owner, w, randomUUID()), 404, 'NOT_FOUND');
    expectError(await w.owner.client.del(`/api/teams/${w.teamId}/members/nope`), 400, 'VALIDATION_FAILED');
    expect((await remove(a, w, a.id)).status).toBe(204);
    expectError(await remove(a, w, a.id), 404, 'NOT_FOUND');
    expect((await remove(w.owner, w, b.id)).status).toBe(204);
    expectError(await remove(w.owner, w, b.id), 404, 'NOT_FOUND'); // idempotent: the second call changes nothing
    expect((await w.owner.client.get<{ userId: string }[]>(`/api/teams/${w.teamId}/members`)).body.map((x) => x.userId)).toEqual([w.owner.id]);
  });

  it('can be invited and join again, starting with nothing', async () => {
    const w = await makeWorld(api.baseUrl);
    const m = await mate(w);
    await w.owner.client.put(`/api/pages/${w.pageId}/shares/${m.id}`, { role: 'editor' });
    expect((await remove(w.owner, w, m.id)).status).toBe(204);
    await joinTeam(api.core.pool as never, w.owner, w.teamId, m);
    expectError(await m.client.get(`/api/pages/${w.pageId}`), 404, 'NOT_FOUND');
  });

  it('racing an edit: the edit is either stored before the removal or refused, never after', async () => {
    for (let i = 0; i < ctx.stressIterations; i++) {
      const w = await makeWorld(api.baseUrl);
      const m = await mate(w);
      await w.owner.client.put(`/api/pages/${w.pageId}/shares/${m.id}`, { role: 'editor' });
      const live = await openDoc(api.baseUrl, m.token, w.pageId);
      const [edit, gone] = await Promise.all([live.edit(() => appendBlock(live.doc, block(`r${i}`, 'race'))), remove(w.owner, w, m.id)]);
      expect(gone.status).toBe(204);
      const after = await live.edit(() => appendBlock(live.doc, block(`s${i}`, 'after')));
      expect(after.ack.status).not.toBe('acked');
      const rows = await api.core.pool.query<{ acl_version: number }>('SELECT acl_version FROM doc_updates WHERE doc_id = $1 AND author_id = $2 AND kind = $3', [w.pageId, m.id, 'client']);
      expect(rows.rowCount).toBe(edit.ack.status === 'acked' ? 1 : 0);
      for (const r of rows.rows) expect(r.acl_version).toBeLessThan(await aclVersion(w.pageId));
      live.close();
    }
  });

  it('racing a share or a new page: nothing the person holds survives the removal', async () => {
    for (let i = 0; i < ctx.stressIterations; i++) {
      const w = await makeWorld(api.baseUrl);
      const m = await mate(w);
      const [gone] = await Promise.all([
        remove(w.owner, w, m.id),
        w.owner.client.put(`/api/pages/${w.pageId}/shares/${m.id}`, { role: 'editor' }),
        m.client.post(`/api/teams/${w.teamId}/pages`, { title: 'Sneaky' }),
      ]);
      expect(gone.status).toBe(204);
      const held = await api.core.pool.query('SELECT 1 FROM pages p LEFT JOIN page_access a ON a.page_id = p.id AND a.user_id = $2 WHERE p.team_id = $1 AND (p.owner_id = $2 OR a.user_id IS NOT NULL)', [w.teamId, m.id]);
      expect(held.rowCount).toBe(0);
    }
  });
});
