import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { appendBlock, element, newDoc, requireBlock, textNode } from '@docs/shared/doc/build';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@docs/shared/errors/error-response';
import type { Page } from '@docs/shared/schemas/page';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { startApi, type RunningApi } from '../attacker/app';
import { createClient } from '../attacker/client';
import { joinTeam, makeWorld, registerUser, relogin, type TestUser } from '../attacker/fx';

let ctx: WorkerContext;
let api: RunningApi;
const calls: { pageId: string; userId: string; role: string | null; aclVersion: number }[] = [];
let revocationGate: Promise<void> = Promise.resolve();

beforeAll(async () => {
  ctx = await createWorkerContext();
  api = await startApi(ctx, {}, {
    accessChanged: async (c) => {
      await revocationGate;
      calls.push(c);
    },
  });
});
afterAll(async () => {
  await api.close();
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const pool = () => api.core.pool as unknown as Parameters<typeof joinTeam>[0];
const code = (res: { status: number; body: unknown }, status: number, expected: string) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  const parsed = errorResponseSchema.safeParse(res.body);
  expect(parsed.success).toBe(true);
  expect(parsed.data?.error.code).toBe(expected);
};
const teammate = async (w: { owner: TestUser; teamId: string }, name = 'Mate'): Promise<TestUser> => {
  const u = await registerUser(api.baseUrl, { name });
  await joinTeam(pool(), w.owner, w.teamId, u);
  return u;
};
const share = (w: { owner: TestUser; pageId: string }, u: TestUser, role: string) => w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });

describe('teams', () => {
  it('a user can be in several teams and sees only their own', async () => {
    const u = await registerUser(api.baseUrl);
    const a = await u.client.post<{ id: string }>('/api/teams', { name: 'A' });
    const b = await u.client.post<{ id: string }>('/api/teams', { name: 'B' });
    const list = await u.client.get<{ id: string; role: string }[]>('/api/teams');
    expect(list.body.map((t) => t.id).sort()).toEqual([a.body.id, b.body.id].sort());
    expect(list.body.every((t) => t.role === 'owner')).toBe(true);
    const other = await registerUser(api.baseUrl);
    expect((await other.client.get<unknown[]>('/api/teams')).body).toEqual([]);
    code(await other.client.get(`/api/teams/${a.body.id}/members`), 404, 'NOT_FOUND');
  });

  it('only the team owner invites, and the invitation works once, only for the invited address', async () => {
    const w = await makeWorld(api.baseUrl);
    const mate = await registerUser(api.baseUrl);
    const stranger = await registerUser(api.baseUrl);
    await joinTeam(pool(), w.owner, w.teamId, mate);
    code(await mate.client.post(`/api/teams/${w.teamId}/invitations`, { email: 'x@example.test' }), 403, 'FORBIDDEN');
    code(await stranger.client.post(`/api/teams/${w.teamId}/invitations`, { email: 'x@example.test' }), 404, 'NOT_FOUND');
    code(await w.owner.client.post(`/api/teams/${w.teamId}/invitations`, { email: mate.email }), 409, 'CONFLICT');

    const invited = await registerUser(api.baseUrl);
    await w.owner.client.post(`/api/teams/${w.teamId}/invitations`, { email: invited.email });
    const row = await api.core.pool.query<{ payload: { token: string } }>("SELECT payload FROM outbox WHERE kind = 'invitation-email' AND payload->>'email' = $1", [invited.email]);
    const token = row.rows[0]?.payload.token ?? '';
    code(await stranger.client.post('/api/invitations/accept', { token }), 404, 'NOT_FOUND'); // someone else's link is useless
    expect((await invited.client.post('/api/invitations/accept', { token })).status).toBe(200);
    code(await invited.client.post('/api/invitations/accept', { token }), 404, 'NOT_FOUND'); // single use
    const members = await w.owner.client.get<{ userId: string }[]>(`/api/teams/${w.teamId}/members`);
    expect(members.body.map((m) => m.userId)).toContain(invited.id);
  });

  it('an invitation expires on the injected clock', async () => {
    const w = await makeWorld(api.baseUrl);
    const invited = await registerUser(api.baseUrl);
    await w.owner.client.post(`/api/teams/${w.teamId}/invitations`, { email: invited.email });
    const row = await api.core.pool.query<{ payload: { token: string } }>("SELECT payload FROM outbox WHERE kind = 'invitation-email' AND payload->>'email' = $1", [invited.email]);
    const ms = (api.core.env.INVITATION_TTL_DAYS + 1) * 86_400_000;
    api.core.offsetClock?.advance(ms);
    try {
      const later = await relogin(api.baseUrl, invited);
      code(await later.client.post('/api/invitations/accept', { token: row.rows[0]?.payload.token }), 404, 'NOT_FOUND');
    } finally {
      api.core.offsetClock?.advance(-ms);
    }
  });
});

describe('pages and access', () => {
  it('a new page is private: not readable, listed or fetchable by a teammate until shared', async () => {
    const w = await makeWorld(api.baseUrl);
    const mate = await teammate(w);
    code(await mate.client.get(`/api/pages/${w.pageId}`), 404, 'NOT_FOUND');
    code(await mate.client.get(`/api/pages/${w.pageId}/content`), 404, 'NOT_FOUND');
    expect((await mate.client.get<Page[]>(`/api/teams/${w.teamId}/pages`)).body).toEqual([]);
    expect((await share(w, mate, 'viewer')).status).toBe(204);
    const seen = await mate.client.get<Page>(`/api/pages/${w.pageId}`);
    expect([seen.status, seen.body.role]).toEqual([200, 'viewer']);
    expect((await mate.client.get<Page[]>(`/api/teams/${w.teamId}/pages`)).body.map((p) => p.id)).toEqual([w.pageId]);
  });

  it('a page of another team is NOT_FOUND, never FORBIDDEN, and a malformed id is a 400', async () => {
    const a = await makeWorld(api.baseUrl);
    const b = await makeWorld(api.baseUrl);
    code(await b.owner.client.get(`/api/pages/${a.pageId}`), 404, 'NOT_FOUND');
    code(await b.owner.client.get(`/api/pages/${randomUUID()}`), 404, 'NOT_FOUND');
    code(await b.owner.client.get('/api/pages/not-a-uuid'), 400, 'VALIDATION_FAILED');
    code(await b.owner.client.get(`/api/teams/${a.teamId}/pages`), 404, 'NOT_FOUND');
    code(await b.owner.client.post(`/api/teams/${a.teamId}/pages`, { title: 'x' }), 404, 'NOT_FOUND');
  });

  it('enforces roles on edits: viewer and commenter cannot rename, editor can but cannot ban or share', async () => {
    const w = await makeWorld(api.baseUrl);
    const [viewer, commenter, editor] = await Promise.all([teammate(w, 'V'), teammate(w, 'C'), teammate(w, 'E')]);
    await share(w, viewer, 'viewer');
    await share(w, commenter, 'commenter');
    await share(w, editor, 'editor');
    for (const u of [viewer, commenter]) code(await u.client.patch(`/api/pages/${w.pageId}`, { title: 'hacked' }), 403, 'FORBIDDEN');
    expect((await editor.client.patch<Page>(`/api/pages/${w.pageId}`, { title: 'Renamed' })).body.title).toBe('Renamed');
    code(await editor.client.patch(`/api/pages/${w.pageId}`, { directEditBanned: true }), 403, 'FORBIDDEN');
    code(await editor.client.put(`/api/pages/${w.pageId}/shares/${viewer.id}`, { role: 'editor' }), 403, 'FORBIDDEN');
    code(await editor.client.del(`/api/pages/${w.pageId}`), 403, 'FORBIDDEN');
    code(await editor.client.post(`/api/pages/${w.pageId}/public-link`), 403, 'FORBIDDEN');
    expect((await w.owner.client.patch<Page>(`/api/pages/${w.pageId}`, { directEditBanned: true })).body.directEditBanned).toBe(true);
  });

  it('rejects mass assignment and unknown fields on pages', async () => {
    const w = await makeWorld(api.baseUrl);
    for (const bad of [{ title: 'x', ownerId: randomUUID() }, { title: 'x', aclVersion: 99 }, { title: '' }, { title: 'x'.repeat(201) }, { title: 'x', parentId: 'nope' }]) {
      code(await w.owner.client.post(`/api/teams/${w.teamId}/pages`, bad), 400, 'VALIDATION_FAILED');
    }
    code(await w.owner.client.patch(`/api/pages/${w.pageId}`, { ownerId: randomUUID() }), 400, 'VALIDATION_FAILED');
  });

  it('a child starts with its parent’s shares and needs edit rights on the parent', async () => {
    const w = await makeWorld(api.baseUrl);
    const [viewer, editor] = await Promise.all([teammate(w, 'V'), teammate(w, 'E')]);
    await share(w, viewer, 'viewer');
    await share(w, editor, 'editor');
    code(await viewer.client.post(`/api/teams/${w.teamId}/pages`, { title: 'child', parentId: w.pageId }), 403, 'FORBIDDEN');
    const child = await editor.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'child', parentId: w.pageId });
    expect([child.status, child.body.ownerId, child.body.role]).toEqual([201, editor.id, 'owner']);
    const seenByViewer = await viewer.client.get<Page>(`/api/pages/${child.body.id}`);
    expect([seenByViewer.status, seenByViewer.body.role]).toEqual([200, 'viewer']);
  });
});

describe('page tree', () => {
  it('refuses cycles and cross-team moves, accepts valid moves', async () => {
    const w = await makeWorld(api.baseUrl);
    const mk = async (parentId: string) => (await w.owner.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'c', parentId })).body.id;
    const child = await mk(w.pageId);
    const grand = await mk(child);
    code(await w.owner.client.post(`/api/pages/${w.pageId}/move`, { parentId: grand }), 409, 'PAGE_MOVE_CYCLE');
    code(await w.owner.client.post(`/api/pages/${w.pageId}/move`, { parentId: w.pageId }), 409, 'PAGE_MOVE_CYCLE');
    const other = await makeWorld(api.baseUrl);
    await w.owner.client.post(`/api/teams/${w.teamId}/invitations`, { email: other.owner.email });
    code(await w.owner.client.post(`/api/pages/${child}/move`, { parentId: other.pageId }), 404, 'NOT_FOUND');
    expect((await w.owner.client.post<Page>(`/api/pages/${grand}/move`, { parentId: w.pageId })).body.parentId).toBe(w.pageId);
    expect((await w.owner.client.post<Page>(`/api/pages/${grand}/move`, { parentId: null })).body.parentId).toBeNull();
  });

  it('only the owner moves a page', async () => {
    const w = await makeWorld(api.baseUrl);
    const editor = await teammate(w);
    await share(w, editor, 'editor');
    code(await editor.client.post(`/api/pages/${w.pageId}/move`, { parentId: null }), 403, 'FORBIDDEN');
  });

  it('trash hides the whole subtree, restore brings it back, and 30 days (injected clock) end restore', async () => {
    const w = await makeWorld(api.baseUrl);
    const child = (await w.owner.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'c', parentId: w.pageId })).body.id;
    expect((await w.owner.client.del(`/api/pages/${w.pageId}`)).status).toBe(204);
    code(await w.owner.client.get(`/api/pages/${w.pageId}`), 404, 'NOT_FOUND');
    code(await w.owner.client.get(`/api/pages/${child}`), 404, 'NOT_FOUND');
    expect((await w.owner.client.get<Page[]>(`/api/teams/${w.teamId}/pages`)).body).toEqual([]);
    expect((await w.owner.client.get<Page[]>(`/api/teams/${w.teamId}/trash`)).body.map((p) => p.id)).toEqual([w.pageId]);
    code(await w.owner.client.post(`/api/pages/${child}/restore`), 404, 'NOT_FOUND'); // only the trashed root restores
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/restore`)).status).toBe(200);
    expect((await w.owner.client.get(`/api/pages/${child}`)).status).toBe(200);

    await w.owner.client.del(`/api/pages/${w.pageId}`);
    const days = api.core.env.TRASH_RETENTION_DAYS;
    api.core.offsetClock?.advance(days * 86_400_000 + 1000);
    try {
      const later = await relogin(api.baseUrl, w.owner);
      code(await later.client.post(`/api/pages/${w.pageId}/restore`), 410, 'RESTORE_EXPIRED');
    } finally {
      api.core.offsetClock?.advance(-(days * 86_400_000 + 1000));
    }
  });

  it('a shared reader cannot restore or even see someone else’s trash', async () => {
    const w = await makeWorld(api.baseUrl);
    const mate = await teammate(w);
    await share(w, mate, 'editor');
    await w.owner.client.del(`/api/pages/${w.pageId}`);
    code(await mate.client.post(`/api/pages/${w.pageId}/restore`), 404, 'NOT_FOUND');
    expect((await mate.client.get<Page[]>(`/api/teams/${w.teamId}/trash`)).body).toEqual([]);
  });
});

describe('sharing and revocation', () => {
  it('shares only with team members, never with the owner, and lists shares to the owner only', async () => {
    const w = await makeWorld(api.baseUrl);
    const outsider = await registerUser(api.baseUrl);
    const mate = await teammate(w);
    code(await share(w, outsider, 'viewer'), 400, 'SHARE_TARGET_NOT_MEMBER');
    code(await w.owner.client.put(`/api/pages/${w.pageId}/shares/${w.owner.id}`, { role: 'viewer' }), 403, 'FORBIDDEN');
    code(await w.owner.client.put(`/api/pages/${w.pageId}/shares/${mate.id}`, { role: 'owner' }), 400, 'VALIDATION_FAILED');
    await share(w, mate, 'commenter');
    expect((await w.owner.client.get<{ userId: string; role: string }[]>(`/api/pages/${w.pageId}/shares`)).body).toMatchObject([{ userId: mate.id, role: 'commenter' }]);
    code(await mate.client.get(`/api/pages/${w.pageId}/shares`), 403, 'FORBIDDEN');
  });

  it('changing access bumps the ACL version, and revocation takes effect before the response returns', async () => {
    const w = await makeWorld(api.baseUrl);
    const mate = await teammate(w);
    await share(w, mate, 'editor');
    const before = (await w.owner.client.get<Page>(`/api/pages/${w.pageId}`)).body.aclVersion;

    let release: () => void = () => undefined;
    revocationGate = new Promise((r) => (release = r));
    let answered = false;
    const pending = w.owner.client.del(`/api/pages/${w.pageId}/shares/${mate.id}`).then((r) => {
      answered = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 150)); // the only wait: proving something does NOT happen yet
    expect(answered).toBe(false); // the response waits for the realtime layer to cut the user off
    expect((await mate.client.get(`/api/pages/${w.pageId}`)).status).toBe(404); // and the database already denies them
    release();
    expect((await pending).status).toBe(204);
    revocationGate = Promise.resolve();

    expect((await w.owner.client.get<Page>(`/api/pages/${w.pageId}`)).body.aclVersion).toBe(before + 1);
    expect(calls.at(-1)).toMatchObject({ pageId: w.pageId, userId: mate.id, role: null });
  });
});

describe('public links', () => {
  it('shows the page without pending suggestions and without anybody’s ids', async () => {
    const w = await makeWorld(api.baseUrl);
    const suggester = randomUUID();
    const sid = randomUUID();
    const mid = randomUUID();
    const d = newDoc();
    appendBlock(d, element('paragraph', { bid: 'b-secret', sid: 'section-secret' }, [textNode('kept DELETED ADDED'), element('mention', { mid, userId: suggester, label: 'Rae' })]));
    appendBlock(d, element('paragraph', { bid: 'b2', sg: sid, sga: suggester }, [textNode('SUGGESTED BLOCK')]));
    const text = requireBlock(d, 'b-secret').get(0) as Y.XmlText;
    text.format(5, 7, { suggestionDelete: { sid, author: suggester } });
    text.format(13, 5, { suggestionInsert: { sid, author: suggester } });
    text.format(0, 4, { link: { href: 'https://example.test/', by: suggester } });
    await api.core.pool.query("INSERT INTO doc_leases (doc_id, epoch, expires_at) VALUES ($1, 0, now()) ON CONFLICT DO NOTHING", [w.pageId]);
    await api.core.pool.query(
      "INSERT INTO doc_updates (doc_id, seq, client_id, client_update_id, author_id, yjs_client_id, lease_epoch, acl_version, kind, payload, created_at) VALUES ($1, 1, $2, $3, $4, 1, (SELECT epoch FROM doc_leases WHERE doc_id = $1), 0, 'client', $5, now())",
      [w.pageId, randomUUID(), randomUUID(), w.owner.id, Buffer.from(Y.encodeStateAsUpdate(d))],
    );
    const link = await w.owner.client.post<{ token: string }>(`/api/pages/${w.pageId}/public-link`);
    const view = JSON.stringify((await createClient(api.baseUrl).get<{ content: unknown[] }>(`/api/public/${link.body.token}`)).body.content);
    for (const shown of ['kept', 'DELETED', 'Rae', 'https://example.test/']) expect(view).toContain(shown);
    for (const hidden of ['ADDED', 'SUGGESTED BLOCK', suggester, sid, mid, 'b-secret', 'section-secret', 'suggestion']) expect(view).not.toContain(hidden);
  });

  it('opens exactly one page, read-only, without a login, and dies on revoke', async () => {
    const w = await makeWorld(api.baseUrl);
    const child = (await w.owner.client.post<Page>(`/api/teams/${w.teamId}/pages`, { title: 'Secret child', parentId: w.pageId })).body.id;
    const link = await w.owner.client.post<{ token: string }>(`/api/pages/${w.pageId}/public-link`);
    expect(link.status).toBe(201);
    const anon = createClient(api.baseUrl);
    const view = await anon.get<{ title: string; content: unknown[] }>(`/api/public/${link.body.token}`);
    expect([view.status, view.body.title]).toEqual([200, 'Doc']);
    expect(JSON.stringify(view.body)).not.toContain('Secret child');
    for (const path of [`/api/public/${link.body.token}/${child}`, `/api/public/${link.body.token}/children`, `/api/pages/${child}`, `/api/pages/${w.pageId}`]) {
      expect((await anon.get(path)).status, path).toBeGreaterThanOrEqual(401);
    }
    expect((await anon.put(`/api/public/${link.body.token}`, { title: 'x' })).status).toBe(404);
    expect((await w.owner.client.del(`/api/pages/${w.pageId}/public-link`)).status).toBe(204);
    code(await anon.get(`/api/public/${link.body.token}`), 404, 'NOT_FOUND');
  });

  it('a link for one page never opens another, and bad tokens are plain errors', async () => {
    const a = await makeWorld(api.baseUrl);
    const b = await makeWorld(api.baseUrl);
    const link = await a.owner.client.post<{ token: string }>(`/api/pages/${a.pageId}/public-link`);
    code(await b.owner.client.post(`/api/pages/${a.pageId}/public-link`), 404, 'NOT_FOUND');
    const anon = createClient(api.baseUrl);
    code(await anon.get(`/api/public/${link.body.token.slice(0, -2)}xx`), 404, 'NOT_FOUND');
    code(await anon.get('/api/public/short'), 400, 'VALIDATION_FAILED');
    code(await anon.get(`/api/public/${'a'.repeat(40)}%27%20OR%201=1`), 400, 'VALIDATION_FAILED');
    await a.owner.client.del(`/api/pages/${a.pageId}`);
    code(await anon.get(`/api/public/${link.body.token}`), 404, 'NOT_FOUND'); // a trashed page is not served
  });
});
