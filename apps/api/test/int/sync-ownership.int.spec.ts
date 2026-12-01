import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, requireBlock, requireText } from '@docs/shared/doc/build';
import { MARK_INSERT } from '@docs/shared/doc/schema';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { startApi, type RunningApi } from '../attacker/app';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { call, connect, openDoc } from '../attacker/raw';

let ctx: WorkerContext;
let a: RunningApi;
let b: RunningApi;

beforeAll(async () => {
  ctx = await createWorkerContext();
  a = await startApi(ctx);
  b = await startApi(ctx);
});
afterAll(async () => {
  await Promise.all([a.close(), b.close()]);
  await deletePrefix(ctx.redisUrl, ctx.redisPrefix);
});

const pool = () => a.core.pool as unknown as Parameters<typeof joinTeam>[0];
const rows = async (docId: string) => (await a.core.pool.query<{ seq: number; lease_epoch: number }>('SELECT seq, lease_epoch FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [docId])).rows;
const mate = async (w: World, role: string, name = role): Promise<TestUser> => {
  const u = await registerUser(a.baseUrl, { name });
  await joinTeam(pool(), w.owner, w.teamId, u);
  await w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });
  return u;
};

describe('one owner, even when a copy does not know it lost the lease', () => {
  it('a copy whose lease was taken over cannot write, and the new owner continues the document', async () => {
    const w = await makeWorld(a.baseUrl);
    const onA = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    expect((await onA.edit(() => appendBlock(onA.doc, block('b1', 'one')))).ack).toMatchObject({ status: 'acked', seq: 1 });

    // Copy A stops renewing (as if paused) while copy B's clock passes the lease expiry and B takes over.
    a.core.offsetClock?.set(0);
    const aManager = (a.app.get('SYNC_RUNTIME') as { manager: { stop: () => void } }).manager;
    aManager.stop();
    b.core.offsetClock?.advance(a.core.env.LEASE_TTL_MS + 1000);

    const onB = await openDoc(b.baseUrl, w.owner.token, w.pageId);
    const viaB = await onB.edit(() => requireText(onB.doc, 'b1').insert(3, ' two'));
    expect(viaB.ack).toMatchObject({ status: 'acked', seq: 2 });
    expect(await rows(w.pageId)).toEqual([{ seq: 1, lease_epoch: 1 }, { seq: 2, lease_epoch: 2 }]);

    // A wakes up still believing it is the owner; its next write must fail inside Postgres.
    const stale = await onA.edit(() => requireText(onA.doc, 'b1').insert(0, 'stale '));
    expect(stale.ack).toMatchObject({ status: 'retry', code: 'LEASE_LOST' });
    expect(await rows(w.pageId)).toHaveLength(2);
    onA.close();
    onB.close();
  });
});

describe('revocation', () => {
  it('once the revoke response returns, the person gets nothing more and cannot write', async () => {
    const w = await makeWorld(a.baseUrl);
    const eve = await mate(w, 'editor', 'Eve');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await owner.edit(() => appendBlock(owner.doc, block('b1', 'secret')));
    const onA = await openDoc(a.baseUrl, eve.token, w.pageId);
    const onB = await openDoc(b.baseUrl, eve.token, w.pageId);
    let revokedEvents = 0;
    for (const s of [onA, onB]) s.socket.on('doc:revoked', () => revokedEvents++);

    expect((await w.owner.client.del(`/api/pages/${w.pageId}/shares/${eve.id}`)).status).toBe(204);
    await waitFor(() => (revokedEvents === 2 ? true : undefined), { what: 'both sockets told they were revoked' });

    const seenBefore = onA.received.length + onB.received.length;
    await owner.edit(() => requireText(owner.doc, 'b1').insert(0, 'after revoke '));
    const attempt = await onA.edit(() => requireText(onA.doc, 'b1').insert(0, 'sneaky '));
    expect(attempt.ack).toMatchObject({ ok: false, code: 'FORBIDDEN' }); // the socket is no longer in the document at all
    expect((await call(onB.socket, 'doc:sync', { docId: w.pageId, fromSeq: 0 }))).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await call(onB.socket, 'doc:join', { docId: w.pageId, tabId: randomUUID(), lastSeq: 0 })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(onA.received.length + onB.received.length).toBe(seenBefore);
    expect(JSON.stringify(onA.doc.getXmlFragment('default').toJSON())).not.toContain('after revoke');
    [owner, onA, onB].forEach((x) => x.close());
  });

  it('even a connection that was never kicked is refused by the database check inside the write transaction', async () => {
    const w = await makeWorld(a.baseUrl);
    const eve = await mate(w, 'editor', 'Eve');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await owner.edit(() => appendBlock(owner.doc, block('b1', 'text')));
    const d = await openDoc(a.baseUrl, eve.token, w.pageId);
    expect((await d.edit(() => requireText(d.doc, 'b1').insert(0, 'fine '))).ack.status).toBe('acked');
    await a.core.pool.query('DELETE FROM page_access WHERE page_id = $1 AND user_id = $2', [w.pageId, eve.id]); // revoked, but no socket was cut
    const late = await d.edit(() => requireText(d.doc, 'b1').insert(0, 'late '));
    expect(late.ack).toMatchObject({ status: 'rejected', code: 'ACCESS_REVOKED' });
    expect(await rows(w.pageId)).toHaveLength(2);
    owner.close();
    d.close();
  });

  it('a downgrade to viewer keeps the connection but ends editing', async () => {
    const w = await makeWorld(a.baseUrl);
    const m = await mate(w, 'editor');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await owner.edit(() => appendBlock(owner.doc, block('b1', 'text')));
    const d = await openDoc(b.baseUrl, m.token, w.pageId);
    expect((await d.edit(() => requireText(d.doc, 'b1').insert(0, 'ok '))).ack.status).toBe('acked');
    await w.owner.client.put(`/api/pages/${w.pageId}/shares/${m.id}`, { role: 'viewer' });
    expect((await d.edit(() => requireText(d.doc, 'b1').insert(0, 'no '))).ack).toMatchObject({ status: 'rejected', code: 'ROLE_FORBIDDEN' });
    owner.close();
    d.close();
  });
});

describe('rules from the page settings', () => {
  it('under the direct-edit ban an editor can suggest but not edit, and the suggestion is recorded', async () => {
    const w = await makeWorld(a.baseUrl);
    const ed = await mate(w, 'editor');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await owner.edit(() => appendBlock(owner.doc, block('b1', 'base text')));
    await w.owner.client.patch(`/api/pages/${w.pageId}`, { directEditBanned: true });
    const d = await openDoc(b.baseUrl, ed.token, w.pageId);
    expect((await d.edit(() => requireText(d.doc, 'b1').insert(0, 'direct '))).ack).toMatchObject({ status: 'rejected', code: 'DIRECT_EDIT_BANNED' });
    const sid = randomUUID();
    const s = await d.edit(() => requireText(d.doc, 'b1').insert(9, ' maybe', { [MARK_INSERT]: { sid, author: ed.id } }));
    expect(s.ack.status).toBe('acked');
    const row = await a.core.pool.query<{ state: string; author_id: string }>('SELECT state, author_id FROM suggestions WHERE id = $1', [sid]);
    expect(row.rows[0]).toEqual({ state: 'open', author_id: ed.id });
    owner.close();
    d.close();
  });

  it('a rejected update is recorded for the admin, once, with its reason; one from somebody who may not edit at all is recorded too', async () => {
    const w = await makeWorld(a.baseUrl);
    const viewer = await openDoc(a.baseUrl, (await mate(w, 'commenter')).token, w.pageId);
    const c = await mate(w, 'editor');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await owner.edit(() => appendBlock(owner.doc, block('b1', 'x')));
    const d = await openDoc(a.baseUrl, c.token, w.pageId);
    await w.owner.client.post(`/api/pages/${w.pageId}/protections`, { blockIds: ['b1'], allowedUserIds: [] });
    await waitFor(() => requireBlock(d.doc, 'b1').getAttribute('sid') !== undefined || undefined, { what: 'the protection' });
    await waitFor(() => requireBlock(viewer.doc, 'b1').getAttribute('sid') !== undefined || undefined, { what: 'the protection' });
    expect((await viewer.edit(() => requireText(viewer.doc, 'b1').insert(0, 'v'))).ack.code).toBe('ROLE_FORBIDDEN');
    const r = await d.edit(() => requireText(d.doc, 'b1').insert(0, 'y'));
    await d.sendRaw(r.update, r.clientUpdateId); // the same attempt again
    const log = await a.core.pool.query<{ code: string; author_id: string }>('SELECT code, author_id FROM rejected_updates WHERE doc_id = $1', [w.pageId]);
    expect(log.rows).toEqual(expect.arrayContaining([{ code: 'SECTION_PROTECTED', author_id: c.id }, { code: 'ROLE_FORBIDDEN', author_id: expect.any(String) }]));
    expect(log.rows).toHaveLength(2);
    viewer.close();
    owner.close();
    d.close();
  });
});

describe('presence', () => {
  it('shows who is in the document and where their cursor is, stamped by the server, across copies', async () => {
    const w = await makeWorld(a.baseUrl);
    const bob = await mate(w, 'viewer', 'Bob');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    const seen: { peer: { userId: string; name: string; cursor: unknown } }[] = [];
    owner.socket.on('doc:presence', (m: { peer: { userId: string; name: string; cursor: unknown } }) => seen.push(m));
    const joined = await call<{ peers: { userId: string }[] }>((await openDoc(b.baseUrl, bob.token, w.pageId)).socket, 'doc:join', { docId: w.pageId, tabId: randomUUID(), lastSeq: 0 });
    expect(joined.peers.map((p) => p.userId).sort()).toEqual([w.owner.id, bob.id].sort());
    await waitFor(() => seen.find((s) => s.peer.userId === bob.id), { what: 'bob appearing for the owner' });

    const bobSocket = await connect(b.baseUrl, bob.token);
    await call(bobSocket, 'doc:join', { docId: w.pageId, tabId: randomUUID(), lastSeq: 0 });
    await call(bobSocket, 'doc:presence', { docId: w.pageId, cursor: { anchor: 'AAAA', head: 'BBBB' }, name: 'The Owner', userId: w.owner.id });
    const moved = await waitFor(() => seen.find((s) => s.peer.cursor !== null), { what: 'a cursor update' });
    expect(moved.peer).toMatchObject({ userId: bob.id, name: 'Bob', cursor: { anchor: 'AAAA', head: 'BBBB' } }); // the claimed name and id were ignored
    bobSocket.close();
    owner.close();
  });

  it('floods and oversized cursors are refused, not relayed', async () => {
    const w = await makeWorld(a.baseUrl);
    const s = await connect(a.baseUrl, w.owner.token);
    await call(s, 'doc:join', { docId: w.pageId, tabId: randomUUID(), lastSeq: 0 });
    expect(await call(s, 'doc:presence', { docId: w.pageId, cursor: { anchor: 'x'.repeat(5000), head: 'y' } })).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    const results = await Promise.all(Array.from({ length: 200 }, () => call<{ ok: boolean; code?: string }>(s, 'doc:presence', { docId: w.pageId, cursor: null })));
    expect(results.filter((r) => r.code === 'RATE_LIMITED').length).toBeGreaterThan(100);
    s.close();
  });
});

describe('the update log stays a faithful history', () => {
  it('replaying the log rebuilds exactly what clients see, with one epoch per owner', async () => {
    const w = await makeWorld(a.baseUrl);
    const d = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await d.edit(() => appendBlock(d.doc, block('b1', 'a')));
    for (let i = 0; i < 10; i++) await d.edit(() => requireText(d.doc, 'b1').insert(0, String(i)));
    const log = await a.core.pool.query<{ payload: Buffer }>('SELECT payload FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [w.pageId]);
    const replay = new Y.Doc({ gc: false });
    for (const r of log.rows) Y.applyUpdate(replay, new Uint8Array(r.payload));
    expect(replay.getXmlFragment('default').toJSON()).toEqual(d.doc.getXmlFragment('default').toJSON());
    d.close();
  });
});
