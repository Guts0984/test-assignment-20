import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import type { Page } from '@docs/shared/schemas/page';
import { purgeExpiredTrash } from '@docs/db/sql/notifications';
import { fromPg } from '@docs/db/queryable';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { startApi, type RunningApi } from '../attacker/app';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';

let ctx: WorkerContext;
let api: RunningApi;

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
const newPage = async (u: TestUser, w: World, title: string, parentId?: string): Promise<string> => {
  const res = await u.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return res.body.id;
};
const row = async (id: string) =>
  (await api.core.pool.query<{ parent_id: string | null; trashed_at: Date | null; trashed_root_id: string | null }>('SELECT parent_id, trashed_at, trashed_root_id FROM pages WHERE id = $1', [id])).rows[0];
const exists = async (id: string) => (await row(id)) !== undefined;
const purge = (atMs: number) => purgeExpiredTrash(fromPg(api.core.pool), new Date(atMs));
const FUTURE = Date.now() + 365 * 86_400_000;

/** owner: root. mate (an editor of root): child under it. owner: grandchild under the child. */
const family = async () => {
  const w = await makeWorld(api.baseUrl);
  const mate = await registerUser(api.baseUrl, { name: 'Mate' });
  await joinTeam(api.core.pool as never, w.owner, w.teamId, mate);
  await w.owner.client.put(`/api/pages/${w.pageId}/shares/${mate.id}`, { role: 'editor' });
  const child = await newPage(mate, w, 'Mate’s child', w.pageId);
  await mate.client.put(`/api/pages/${child}/shares/${w.owner.id}`, { role: 'editor' });
  const grandchild = await newPage(w.owner, w, 'Owner’s grandchild', child);
  await mate.client.del(`/api/pages/${child}/shares/${w.owner.id}`); // now the owner cannot even read the child
  const ownChild = await newPage(w.owner, w, 'Owner’s child', w.pageId);
  return { w, mate, child, grandchild, ownChild };
};

describe('trashing a page never takes somebody else’s page along', () => {
  it('a child of another owner survives with everything below it, one level up; own descendants go to the trash', async () => {
    const { w, mate, child, grandchild, ownChild } = await family();
    expectError(await w.owner.client.get(`/api/pages/${child}`), 404, 'NOT_FOUND');
    expect((await w.owner.client.del(`/api/pages/${w.pageId}`)).status).toBe(204);

    const seen = await mate.client.get<Page>(`/api/pages/${child}`);
    expect([seen.status, seen.body.parentId]).toEqual([200, null]);
    expect((await w.owner.client.get<Page>(`/api/pages/${grandchild}`)).body.parentId).toBe(child); // it stays where its parent went
    expect((await row(ownChild))?.trashed_root_id).toBe(w.pageId);
    expect((await mate.client.get<Page[]>(`/api/teams/${w.teamId}/pages`)).body.map((p) => p.id)).toContain(child);

    expect((await w.owner.client.post(`/api/pages/${w.pageId}/restore`)).status).toBe(200);
    expect((await row(ownChild))?.trashed_at).toBeNull();
    expect((await row(child))?.parent_id).toBeNull(); // a restore does not pull it back under itself
  });

  it('moves the survivor under the nearest ancestor that is still there', async () => {
    const { w, child } = await family();
    const top = await newPage(w.owner, w, 'Top');
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/move`, { parentId: top })).status).toBe(200);
    await w.owner.client.del(`/api/pages/${w.pageId}`);
    expect((await row(child))?.parent_id).toBe(top);
  });

  it('purging the trash deletes only what its owner trashed: no live page, and no page with days left', async () => {
    const { w, mate, child, grandchild, ownChild } = await family();
    // the mate's child hangs under a trashed page: what an older version of this code left in the database
    await w.owner.client.del(`/api/pages/${w.pageId}`);
    await api.core.pool.query('UPDATE pages SET parent_id = $2 WHERE id = $1', [child, w.pageId]);
    await purge(FUTURE);
    expect([await exists(w.pageId), await exists(ownChild)]).toEqual([false, false]);
    expect([await exists(child), await exists(grandchild)]).toEqual([true, true]);
    expect((await mate.client.get<Page>(`/api/pages/${child}`)).body.parentId).toBeNull();
  });

  it('a page trashed later than its trashed parent keeps its own 30 days', async () => {
    const w = await makeWorld(api.baseUrl);
    const inner = await newPage(w.owner, w, 'Inner', w.pageId);
    await w.owner.client.del(`/api/pages/${inner}`);
    await w.owner.client.del(`/api/pages/${w.pageId}`);
    const day = 86_400_000;
    await api.core.pool.query("UPDATE pages SET trashed_at = now() - interval '40 days' WHERE id = $1", [w.pageId]);
    await purge(Date.now() - 30 * day);
    expect([await exists(w.pageId), await exists(inner)]).toEqual([false, true]);
    expect((await w.owner.client.post<Page>(`/api/pages/${inner}/restore`)).body.parentId).toBeNull();
  });
});

describe('trash, restore, move and create at the same time', () => {
  it('a page moved or created under a page that is being trashed is never left hanging under the trash', async () => {
    for (let i = 0; i < ctx.stressIterations * 2; i++) {
      const w = await makeWorld(api.baseUrl);
      const mate = await registerUser(api.baseUrl, { name: 'Mate' });
      await joinTeam(api.core.pool as never, w.owner, w.teamId, mate);
      await w.owner.client.put(`/api/pages/${w.pageId}/shares/${mate.id}`, { role: 'editor' });
      const loose = await newPage(mate, w, 'Loose');
      const [trashed, moved, created] = await Promise.all([
        w.owner.client.del(`/api/pages/${w.pageId}`),
        mate.client.post(`/api/pages/${loose}/move`, { parentId: w.pageId }),
        mate.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'New', parentId: w.pageId }),
      ]);
      expect(trashed.status).toBe(204);
      expect([200, 404]).toContain(moved.status);
      expect([201, 404]).toContain(created.status);
      const hanging = await api.core.pool.query('SELECT 1 FROM pages c JOIN pages p ON p.id = c.parent_id WHERE c.team_id = $1 AND c.trashed_at IS NULL AND p.trashed_at IS NOT NULL', [w.teamId]);
      expect(hanging.rowCount).toBe(0);
      expect((await row(loose))?.trashed_at).toBeNull();
    }
  });

  it('a page is never moved while it is being trashed, and a restore next to a trash of the parent leaves no orphan', async () => {
    for (let i = 0; i < ctx.stressIterations * 2; i++) {
      const w = await makeWorld(api.baseUrl);
      const inner = await newPage(w.owner, w, 'Inner', w.pageId);
      const other = await newPage(w.owner, w, 'Other');
      await w.owner.client.del(`/api/pages/${inner}`);
      const results = await Promise.all([
        w.owner.client.post(`/api/pages/${inner}/restore`),
        w.owner.client.del(`/api/pages/${w.pageId}`),
        w.owner.client.post(`/api/pages/${other}/move`, { parentId: w.pageId }),
        w.owner.client.del(`/api/pages/${other}`),
      ]);
      expect(results.every((r) => r.status < 500)).toBe(true);
      const bad = await api.core.pool.query(
        `SELECT c.id FROM pages c LEFT JOIN pages p ON p.id = c.parent_id LEFT JOIN pages r ON r.id = c.trashed_root_id
          WHERE c.team_id = $1 AND ((c.trashed_at IS NULL AND p.trashed_at IS NOT NULL) OR (c.trashed_at IS NOT NULL AND r.trashed_at IS NULL))`,
        [w.teamId],
      );
      expect(bad.rowCount).toBe(0);
    }
  });

  it('two trashes of one page are one trash, and only its root restores', async () => {
    const w = await makeWorld(api.baseUrl);
    const inner = await newPage(w.owner, w, 'Inner', w.pageId);
    const both = await Promise.all([w.owner.client.del(`/api/pages/${w.pageId}`), w.owner.client.del(`/api/pages/${w.pageId}`)]);
    expect(both.map((r) => r.status).sort()).toEqual([204, 404]);
    expectError(await w.owner.client.post(`/api/pages/${inner}/restore`), 404, 'NOT_FOUND');
    const back = await Promise.all([w.owner.client.post(`/api/pages/${w.pageId}/restore`), w.owner.client.post(`/api/pages/${w.pageId}/restore`)]);
    expect(back.map((r) => r.status).sort()).toEqual([200, 404]);
    expect((await row(inner))?.trashed_at).toBeNull();
  });
});
