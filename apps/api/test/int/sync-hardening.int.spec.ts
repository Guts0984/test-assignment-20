import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, captureUpdate, cloneDoc, fragmentOf, requireBlock, requireText } from '@docs/shared/doc/build';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import { makeFiller } from '@docs/shared/validation/filler';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { startApi, type RunningApi } from '../attacker/app';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { createPeer } from '../attacker/peer';
import { call, openDoc, type OpenDoc } from '../attacker/raw';
import { waitForConnected } from '../attacker/world';

let ctx: WorkerContext;
let a: RunningApi;
let b: RunningApi;
beforeAll(async () => {
  ctx = await createWorkerContext();
  a = await startApi(ctx, { LIMIT_UPDATE_MAX_BYTES: '4000' });
  b = await startApi(ctx, { LIMIT_UPDATE_MAX_BYTES: '4000' });
});
afterAll(async () => {
  await Promise.all([a.close(), b.close()]);
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const pool = () => a.core.pool;
const mate = async (w: World, role: string): Promise<TestUser> => {
  const u = await registerUser(a.baseUrl, { name: role });
  await joinTeam(pool() as never, w.owner, w.teamId, u);
  await w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });
  return u;
};
const scene = async () => {
  const w = await makeWorld(a.baseUrl);
  const ed = await mate(w, 'editor');
  const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
  await owner.edit(() => { appendBlock(owner.doc, block('b1', 'hello')); appendBlock(owner.doc, block('b2', 'world')); });
  const raw = await openDoc(b.baseUrl, ed.token, w.pageId);
  return { w, ed, owner, raw };
};
const rows = async (pageId: string) => (await pool().query<{ n: number }>('SELECT count(*)::int AS n FROM doc_updates WHERE doc_id = $1', [pageId])).rows[0]?.n ?? 0;
/** An update made by hand on a copy of the document, under the sender's own client id. */
const forge = (o: OpenDoc, fn: (d: Y.Doc) => void): Uint8Array => {
  const d = cloneDoc(o.doc);
  d.clientID = o.doc.clientID;
  const u = captureUpdate(d, () => fn(d));
  if (!u) throw new Error('nothing changed');
  return u;
};
/** Puts any content at the end of any shared type, through Yjs's own (untyped) item construction. */
const inject = (d: Y.Doc, parent: unknown, content: unknown, key: string | null = null): void => {
  d.transact((tr) => {
    const left = key === null ? (Y as unknown as { getTypeChildren: (t: unknown) => Y.Item[] }).getTypeChildren(parent).at(-1) ?? null : null;
    const id = Y.createID(d.clientID, Y.getState(d.store, d.clientID));
    new Y.Item(id, left, left ? left.lastId : null, null, null, parent as Y.AbstractType<unknown>, key, content as Y.ContentAny).integrate(tr, 0);
  });
};

describe('content that cannot be part of a page is refused wherever it is put', () => {
  const attacks: Record<string, (d: Y.Doc) => void> = {
    'a plain value in the body': (d) => inject(d, fragmentOf(d), new Y.ContentAny([42])),
    'a JSON value in the body': (d) => inject(d, fragmentOf(d), new Y.ContentJSON([{ x: 1 }])),
    'a sub-document in the body': (d) => inject(d, fragmentOf(d), new Y.ContentDoc(new Y.Doc())),
    'binary in the body': (d) => inject(d, fragmentOf(d), new Y.ContentBinary(new Uint8Array([1]))),
    'bare characters in the body': (d) => inject(d, fragmentOf(d), new Y.ContentString('x')),
    'an embed in the body': (d) => inject(d, fragmentOf(d), new Y.ContentEmbed({ x: 1 })),
    'a map in the body': (d) => inject(d, fragmentOf(d), new Y.ContentType(new Y.Map())),
    'a text node directly in the body': (d) => fragmentOf(d).insert(0, [new Y.XmlText('x')]),
    'a hook in the body': (d) => inject(d, fragmentOf(d), new Y.ContentType(new Y.XmlHook('h') as never)),
    'an attribute on the body itself': (d) => inject(d, fragmentOf(d), new Y.ContentAny(['x']), 'evil'),
    'a plain value inside a block': (d) => inject(d, requireBlock(d, 'b1'), new Y.ContentAny([42])),
    'a sub-document inside a block': (d) => inject(d, requireBlock(d, 'b1'), new Y.ContentDoc(new Y.Doc())),
    'an array inside a block': (d) => inject(d, requireBlock(d, 'b1'), new Y.ContentType(new Y.Array())),
    'a shared type as an attribute': (d) => inject(d, requireBlock(d, 'b1'), new Y.ContentType(new Y.Map()), 'bid'),
    'an embed in text': (d) => requireText(d, 'b1').insertEmbed(0, { image: 'x' }),
    'a plain value in text': (d) => inject(d, requireText(d, 'b1'), new Y.ContentAny([42])),
    'an attribute on text': (d) => inject(d, requireText(d, 'b1'), new Y.ContentAny(['x']), 'k'),
    'a sub-document that is deleted again at once': (d) => { inject(d, fragmentOf(d), new Y.ContentDoc(new Y.Doc())); fragmentOf(d).delete(fragmentOf(d).length - 1, 1); },
    'a good block together with a bad one': (d) => { appendBlock(d, block('ok', 'fine')); inject(d, fragmentOf(d), new Y.ContentAny([1])); },
  };

  it.each(Object.keys(attacks))('%s', async (name) => {
    const { w, owner, raw } = await scene();
    const before = await rows(w.pageId);
    const seen = owner.received.length;
    const ack = await raw.sendRaw(forge(raw, attacks[name] as (d: Y.Doc) => void));
    expect(ack).toMatchObject({ status: 'rejected' });
    expect(['INVALID_DOCUMENT_SHAPE', 'INVALID_UPDATE']).toContain(ack.code);

    // everyone else goes on as if nothing happened: the page opens, can be edited, versioned and restored
    const late = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    expect(fragmentOf(late.doc).toArray().every((n) => n instanceof Y.XmlElement)).toBe(true);
    expect((await late.edit(() => requireText(late.doc, 'b1').insert(0, 'still '))).ack.status).toBe('acked');
    expect((await w.owner.client.get(`/api/pages/${w.pageId}/content`)).status).toBe(200);
    const v = await w.owner.client.post<{ id: string }>(`/api/pages/${w.pageId}/versions`, {});
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/versions/${v.body.id}/restore`)).status).toBe(200);
    expect(await rows(w.pageId)).toBeGreaterThan(before);
    expect(owner.received.slice(seen).filter((m) => m.kind === 'client')).toHaveLength(1); // only "still"
    [owner, raw, late].forEach((o) => o.close());
  });
});

describe('placeholders', () => {
  it('a viewer cannot take another author’s clocks with a refused update', async () => {
    const { w, raw } = await scene();
    const viewer = await openDoc(a.baseUrl, (await mate(w, 'viewer')).token, w.pageId);
    const victim = raw.doc.clientID;
    const next = Y.getState(raw.doc.store, victim);
    const theft = makeFiller([{ client: victim, from: next, length: 1000 }]);
    for (const abandoned of [false, true]) {
      const r = await call<{ status: string; placeholder: boolean }>(viewer.socket, 'doc:update', { docId: w.pageId, clientUpdateId: randomUUID(), update: theft, abandoned });
      expect(r).toMatchObject({ status: 'rejected', placeholder: false });
    }
    expect((await raw.edit(() => requireText(raw.doc, 'b1').insert(0, 'mine '))).ack.status).toBe('acked');
    expect((await w.owner.client.get<unknown>(`/api/pages/${w.pageId}/content`)).body).toSatisfy((x) => JSON.stringify(x).includes('mine '));
  });

  it('neither can another editor', async () => {
    const { w, raw } = await scene();
    const other = await openDoc(a.baseUrl, (await mate(w, 'editor')).token, w.pageId);
    const theft = makeFiller([{ client: raw.doc.clientID, from: Y.getState(raw.doc.store, raw.doc.clientID), length: 50 }]);
    for (const abandoned of [false, true]) {
      const r = await call<{ status: string; placeholder: boolean }>(other.socket, 'doc:update', { docId: w.pageId, clientUpdateId: randomUUID(), update: theft, abandoned });
      expect(r).toMatchObject({ status: 'rejected', placeholder: false });
    }
    expect((await raw.edit(() => requireText(raw.doc, 'b1').insert(0, 'mine '))).ack.status).toBe('acked');
  });

  it('a placeholder can never be aimed at an attribute: it would erase the value that is there (a section id, for example)', async () => {
    const { w, owner, raw } = await scene();
    await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b2'], allowedUserIds: [] });
    await waitFor(() => requireBlock(raw.doc, 'b2').getAttribute('sid') !== undefined || undefined, { what: 'the section marker' });
    const target = (requireBlock(raw.doc, 'b2') as unknown as { _map: Map<string, Y.Item> })._map.get('sid') as Y.Item;
    const d = cloneDoc(raw.doc);
    d.clientID = raw.doc.clientID;
    const item = new Y.Item(Y.createID(d.clientID, Y.getState(d.store, d.clientID)), target, target.lastId, null, null, requireBlock(d, 'b2') as never, 'sid', new Y.ContentString('x'));
    const before = Y.encodeStateVector(d);
    d.transact((tr) => item.integrate(tr, 0));
    const attack = Y.encodeStateAsUpdate(d, before);
    for (const abandoned of [false, true]) {
      expect(await call(raw.socket, 'doc:update', { docId: w.pageId, clientUpdateId: randomUUID(), update: attack, abandoned })).toMatchObject({ status: 'rejected' });
    }
    const late = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    expect(requireBlock(late.doc, 'b2').getAttribute('sid')).toBeTruthy();
    expect((await raw.edit(() => requireText(raw.doc, 'b2').insert(0, 'no'))).ack).toMatchObject({ status: 'rejected' });
    [owner, late].forEach((o) => o.close());
  });

  it('a viewer’s refused edits add nothing to the history and reach nobody', async () => {
    const { w, owner } = await scene();
    const viewer = await openDoc(b.baseUrl, (await mate(w, 'viewer')).token, w.pageId);
    const before = await rows(w.pageId);
    const seen = owner.received.length;
    for (let i = 0; i < 15; i++) expect(await viewer.sendRaw(forge(viewer, (d) => requireText(d, 'b1').insert(0, `no${i}`)))).toMatchObject({ status: 'rejected', code: 'ROLE_FORBIDDEN' });
    expect(await rows(w.pageId)).toBe(before);
    // the admin still sees that somebody tried: one row for the window, not fifteen
    expect((await pool().query("SELECT count(*)::int AS n FROM rejected_updates WHERE doc_id = $1 AND code = 'ROLE_FORBIDDEN'", [w.pageId])).rows[0]).toEqual({ n: 1 });
    await owner.edit(() => requireText(owner.doc, 'b2').insert(0, 'x')); // anything broadcast earlier would have arrived by now
    await waitFor(() => owner.received.length > seen || undefined, { what: 'the owner’s own edit' });
    expect(owner.received.length).toBe(seen + 1);
  });

  it('the same refused update gets the same answer, on either copy, and is recorded once', async () => {
    const { w, raw } = await scene();
    const viewer = await openDoc(b.baseUrl, (await mate(w, 'commenter')).token, w.pageId);
    const u = forge(viewer, (d) => requireText(d, 'b1').insert(0, 'no'));
    const id = randomUUID();
    const first = await viewer.sendRaw(u, id);
    expect(await viewer.sendRaw(u, id)).toMatchObject({ status: 'rejected', code: first.code as string });
    expect((await pool().query('SELECT 1 FROM rejected_updates WHERE client_update_id = $1', [id])).rowCount).toBe(1);
    raw.close();
  });

  it('an oversized update is on the admin’s list of rejected updates', async () => {
    const { w, raw } = await scene();
    const id = randomUUID();
    expect(await raw.sendRaw(forge(raw, (d) => requireText(d, 'b1').insert(0, 'x'.repeat(5000))), id)).toMatchObject({ status: 'rejected', code: 'UPDATE_TOO_LARGE' });
    expect((await pool().query('SELECT code FROM rejected_updates WHERE doc_id = $1 AND client_update_id = $2', [w.pageId, id])).rows).toEqual([{ code: 'UPDATE_TOO_LARGE' }]);
  });
});

describe('a real tab keeps working after a refusal', () => {
  const peerOn = async (w: World, u: TestUser) => {
    const p = await createPeer({ urls: () => [a.baseUrl, b.baseUrl], token: u.token, docId: w.pageId, maxUpdateBytes: 4000 });
    await waitForConnected(p);
    await waitFor(() => p.text().includes('hello') || undefined, { what: 'the document' });
    return p;
  };
  const saved = (p: Awaited<ReturnType<typeof peerOn>>) => waitFor(() => (p.engine.saveState() === 'saved' && p.engine.outbox().length === 0) || undefined, { what: 'saved' });

  it('after pasting too much', async () => {
    const { w, ed } = await scene();
    const p = await peerOn(w, ed);
    p.type(0, 'before ');
    await saved(p);
    p.goOffline();
    p.type(0, 'y'.repeat(6000));
    p.engine.flush();
    p.type(0, 'after ');
    p.engine.flush();
    p.goOnline();
    await saved(p);
    expect(p.rejected().map((r) => r.code)).toEqual(['UPDATE_TOO_LARGE']);
    p.type(0, 'and on ');
    await saved(p);
    expect(p.text()).toContain('before ');
    expect(p.text()).toContain('and on ');
    expect(p.text()).not.toContain('yyyy');
    p.close();
  });

  it('after editing while the page was in the trash', async () => {
    const { w, ed } = await scene();
    const p = await peerOn(w, ed);
    p.type(0, 'kept ');
    await saved(p);
    expect((await w.owner.client.del(`/api/pages/${w.pageId}`)).status).toBe(204);
    p.type(0, 'lost ');
    await waitFor(() => p.rejected().length > 0 || undefined, { what: 'the refusal', timeoutMs: 15_000 });
    expect((await w.owner.client.post(`/api/pages/${w.pageId}/restore`)).status).toBeLessThan(300);
    const again = await peerOn(w, ed);
    again.type(0, 'back ');
    await saved(again);
    p.goOnline();
    await waitFor(() => (p.engine.clientId() !== undefined && p.engine.saveState() === 'saved') || undefined, { what: 'a new author id' });
    p.type(0, 'me too ');
    await saved(p);
    await waitFor(() => again.text().includes('me too ') || undefined, { what: 'the edit at the other tab' });
    expect(again.text()).not.toContain('lost');
    [p, again].forEach((x) => x.close());
  });
});

describe('suggestions', () => {
  it.each([4, 2])('nobody, the owner included, can change who the author of a suggestion is (%i of its 4 characters)', async (n) => {
    const { w, ed, owner, raw } = await scene();
    const sid = randomUUID();
    expect((await raw.edit(() => requireText(raw.doc, 'b1').insert(0, 'idea', { [MARK_INSERT]: { sid, author: ed.id } }))).ack.status).toBe('acked');
    await waitFor(() => requireText(owner.doc, 'b1').toString().includes('idea') || undefined, { what: 'the suggestion' });
    expect(await owner.sendRaw(forge(owner, (d) => requireText(d, 'b1').format(0, n, { [MARK_INSERT]: { sid, author: w.owner.id } })))).toMatchObject({ status: 'rejected', code: 'SUGGESTION_AUTHOR_FORGED' });
    expect((await raw.edit(() => requireText(raw.doc, 'b1').insert(2, 'XX', { [MARK_INSERT]: { sid, author: ed.id } }))).ack.status).toBe('acked');
  });
});

describe('the end of a session ends its sockets', () => {
  it('after logout a listening socket receives nothing more and can send nothing, on either copy', async () => {
    const { w, ed, owner } = await scene();
    const s1 = await openDoc(a.baseUrl, ed.token, w.pageId);
    const s2 = await openDoc(b.baseUrl, ed.token, w.pageId);
    const bystander = await openDoc(b.baseUrl, (await mate(w, 'editor')).token, w.pageId);
    expect((await ed.client.post('/api/auth/logout')).status).toBeLessThan(300);
    await waitFor(() => (!s1.socket.connected && !s2.socket.connected) || undefined, { what: 'both sockets to be cut' });
    const got = s1.received.length + s2.received.length;
    for (let i = 0; i < 5; i++) await owner.edit(() => requireText(owner.doc, 'b2').insert(0, 'secret '));
    await waitFor(() => bystander.received.length >= 5 || undefined, { what: 'others still receiving' });
    expect(s1.received.length + s2.received.length).toBe(got);
    await expect(openDoc(a.baseUrl, ed.token, w.pageId)).rejects.toThrow();
  });

  it('a socket whose access token expired is cut even if it only listens', async () => {
    const { ed, w } = await scene();
    const idle = await openDoc(a.baseUrl, ed.token, w.pageId);
    a.core.offsetClock?.advance((a.core.env.ACCESS_TOKEN_TTL_SEC + 60) * 1000);
    try {
      await waitFor(() => !idle.socket.connected || undefined, { what: 'the expired socket to be cut', timeoutMs: 20_000 });
    } finally {
      a.core.offsetClock?.advance(-(a.core.env.ACCESS_TOKEN_TTL_SEC + 60) * 1000);
    }
  }, 30_000);
});

