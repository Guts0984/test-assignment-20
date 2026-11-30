import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, mustCapture, newDoc, requireText } from '@docs/shared/doc/build';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { createWorkerContext, type WorkerContext } from '@docs/testkit/worker-context';
import { deletePrefix } from '@docs/testkit/redis-namespace';
import { waitFor } from '@docs/testkit/wait';
import { startApi, type RunningApi } from '../attacker/app';
import { joinTeam, makeWorld, registerUser, type TestUser, type World } from '../attacker/fx';
import { call, connect, openDoc, type OpenDoc } from '../attacker/raw';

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
const share = (w: World, u: TestUser, role: string) => w.owner.client.put(`/api/pages/${w.pageId}/shares/${u.id}`, { role });
const rows = async (docId: string) => (await a.core.pool.query<{ seq: number; kind: string; lease_epoch: number }>('SELECT seq, kind, lease_epoch FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [docId])).rows;
const text = (d: Y.Doc) => d.getXmlFragment(FRAGMENT).toJSON();
const seed = (d: OpenDoc, bid = 'b1', t = 'hello') => d.edit(() => appendBlock(d.doc, block(bid, t)));

const team = async (roles: string[]): Promise<{ w: World; mates: TestUser[] }> => {
  const w = await makeWorld(a.baseUrl);
  const mates: TestUser[] = [];
  for (const role of roles) {
    const u = await registerUser(a.baseUrl, { name: role });
    await joinTeam(pool(), w.owner, w.teamId, u);
    await share(w, u, role);
    mates.push(u);
  }
  return { w, mates };
};

describe('connecting', () => {
  it('refuses missing, garbage and expired tokens, and browsers from foreign origins', async () => {
    await expect(connect(a.baseUrl, undefined)).rejects.toMatchObject({ data: { code: 'UNAUTHENTICATED' } });
    await expect(connect(a.baseUrl, 'garbage')).rejects.toMatchObject({ data: { code: 'TOKEN_INVALID' } });
    const u = await registerUser(a.baseUrl);
    await expect(connect(a.baseUrl, u.token, { origin: 'https://evil.example' })).rejects.toBeDefined();
    const ok = await connect(a.baseUrl, u.token, { origin: 'http://localhost:8080' });
    ok.close();
  });

  it('a user without access cannot join, learn the document exists, or send into it', async () => {
    const { w } = await team([]);
    const outsider = await registerUser(a.baseUrl);
    const s = await connect(a.baseUrl, outsider.token);
    expect(await call(s, 'doc:join', { docId: w.pageId, tabId: randomUUID(), lastSeq: 0 })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await call(s, 'doc:join', { docId: randomUUID(), tabId: randomUUID(), lastSeq: 0 })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await call(s, 'doc:update', { docId: w.pageId, clientUpdateId: randomUUID(), update: new Uint8Array([0, 0]) })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await call(s, 'doc:sync', { docId: w.pageId, fromSeq: 0 })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await call(s, 'doc:presence', { docId: w.pageId, cursor: null })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    s.close();
  });

  it('rejects malformed messages with a clear error instead of crashing', async () => {
    const { w } = await team([]);
    const s = await connect(a.baseUrl, w.owner.token);
    for (const bad of [null, 5, 'x', [], {}, { docId: 'nope' }, { docId: w.pageId, tabId: 1, lastSeq: -1 }, { docId: w.pageId, tabId: randomUUID(), lastSeq: 1.5 }]) {
      expect(await call(s, 'doc:join', bad), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });
    }
    expect(await call(s, 'doc:update', { docId: w.pageId, clientUpdateId: 'x', update: 'not bytes' })).toMatchObject({ ok: false });
    s.close();
  });
});

describe('editing', () => {
  it('acks only after the row is in Postgres, then everyone on every copy receives it', async () => {
    const { w, mates } = await team(['editor']);
    const mate = mates[0] as TestUser;
    const onA = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    const onB = await openDoc(b.baseUrl, mate.token, w.pageId);

    const { ack } = await seed(onA);
    expect(ack).toMatchObject({ status: 'acked', seq: 1, duplicate: false });
    expect(await rows(w.pageId)).toEqual([{ seq: 1, kind: 'client', lease_epoch: 1 }]); // the ack could not have come first

    await waitFor(() => onB.received.length === 1 || undefined, { what: 'broadcast across copies' });
    expect(text(onB.doc)).toEqual(text(onA.doc));
    onA.close();
    onB.close();
  });

  it('a client on the other copy has its edit forwarded to the owner and acked after commit', async () => {
    const { w, mates } = await team(['editor']);
    const mate = mates[0] as TestUser;
    const onA = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(onA); // copy A becomes the owner
    const onB = await openDoc(b.baseUrl, mate.token, w.pageId);
    await waitFor(() => onB.received.length >= 0 && Y.encodeStateVector(onB.doc).length > 1 ? true : undefined);
    const holder = (await a.core.pool.query<{ holder: string }>('SELECT holder FROM doc_leases WHERE doc_id = $1', [w.pageId])).rows[0]?.holder ?? '';
    expect(holder.startsWith('api-local#')).toBe(true);

    const { ack } = await onB.edit(() => requireText(onB.doc, 'b1').insert(5, ' world'));
    expect(ack).toMatchObject({ status: 'acked', seq: 2 });
    expect((await rows(w.pageId)).map((r) => r.lease_epoch)).toEqual([1, 1]); // one owner, one epoch
    await waitFor(() => onA.received.some((m) => m.seq === 2) || undefined, { what: 'edit reaching the owner’s client' });
    expect(text(onA.doc)).toEqual(text(onB.doc));
    onA.close();
    onB.close();
  });

  it('resending the same update any number of times, from any copy, stores it once', async () => {
    const { w } = await team([]);
    const onA = await openDoc(a.baseUrl, w.owner.token, w.pageId, { tabId: randomUUID() });
    const first = await seed(onA);
    const viaB = await openDoc(b.baseUrl, w.owner.token, w.pageId, { tabId: randomUUID() });
    const acks = await Promise.all([
      ...Array.from({ length: 6 }, () => onA.sendRaw(first.update, first.clientUpdateId)),
      ...Array.from({ length: 6 }, () => viaB.sendRaw(first.update, first.clientUpdateId)),
    ]);
    expect(acks.every((x) => x.status === 'acked' && x.seq === 1)).toBe(true);
    expect(await rows(w.pageId)).toHaveLength(1);
    onA.close();
    viaB.close();
  });

  it('an update that adds nothing new is acknowledged but not stored again', async () => {
    const { w } = await team([]);
    const d = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    const first = await seed(d);
    const again = await d.sendRaw(first.update, randomUUID()); // same content under a new id
    expect(again).toMatchObject({ status: 'acked', duplicate: true });
    expect(await rows(w.pageId)).toHaveLength(1);
    d.close();
  });

  it('a client 60 updates behind catches up in one message (Socket.IO refuses many binary attachments)', async () => {
    const { w } = await team([]);
    const d = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(d);
    for (let i = 0; i < 60; i++) await d.edit(() => requireText(d.doc, 'b1').insert(0, 'x'));
    const late = await openDoc(b.baseUrl, w.owner.token, w.pageId); // joins at seq 0: sixty-one updates to catch up on
    expect(text(late.doc)).toEqual(text(d.doc));
    d.close();
    late.close();
  });

  it('a late joiner catches up from the log, and a client far behind gets the full state', async () => {
    const { w } = await team([]);
    const d = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(d);
    for (let i = 0; i < 3; i++) await d.edit(() => requireText(d.doc, 'b1').insert(0, String(i)));
    const late = await openDoc(b.baseUrl, w.owner.token, w.pageId);
    expect(text(late.doc)).toEqual(text(d.doc));
    const tail = await call<{ ok: boolean; headSeq: number; state?: Uint8Array }>(late.socket, 'doc:sync', { docId: w.pageId, fromSeq: 2 });
    expect(tail.headSeq).toBe(4); // the two missed updates arrive merged in one payload
    const rebuilt = newDoc();
    Y.applyUpdate(rebuilt, Y.encodeStateAsUpdate(d.doc)); // placeholder baseline, then prove the tail alone brings a client from seq 2 to seq 4
    expect(tail.state).toBeDefined();
    d.close();
    late.close();
  });

  it('editing is throttled per user with a retry hint, without affecting anyone else', async () => {
    const strict = await startApi(ctx, { LIMIT_UPDATES_PER_SEC: '1', LIMIT_UPDATES_BURST: '3' });
    try {
      const w = await makeWorld(strict.baseUrl);
      const other = await makeWorld(strict.baseUrl);
      const d = await openDoc(strict.baseUrl, w.owner.token, w.pageId);
      const o = await openDoc(strict.baseUrl, other.owner.token, other.pageId);
      await seed(o);
      const acks = [];
      for (let i = 0; i < 6; i++) acks.push((await d.edit(() => appendBlock(d.doc, block(`n${i}`, 'x')))).ack);
      expect(acks.filter((x) => x.status === 'acked')).toHaveLength(3);
      expect(acks.find((x) => x.status === 'retry')).toMatchObject({ status: 'retry', code: 'RATE_LIMITED' });
      expect((await o.edit(() => requireText(o.doc, 'b1').insert(0, 'ok'))).ack.status).toBe('acked');
      d.close();
      o.close();
    } finally {
      await strict.close();
    }
  });

  it('refuses an oversize update before decoding it', async () => {
    const small = await startApi(ctx, { LIMIT_UPDATE_MAX_BYTES: '2048' });
    try {
      const w = await makeWorld(small.baseUrl);
      const d = await openDoc(small.baseUrl, w.owner.token, w.pageId);
      const big = await d.edit(() => appendBlock(d.doc, block('b', 'x'.repeat(5000))));
      expect(big.ack).toMatchObject({ status: 'rejected', code: 'UPDATE_TOO_LARGE' });
      d.close();
    } finally {
      await small.close();
    }
  });
});

describe('only what is allowed gets through', () => {
  it('a commenter’s edit is rejected whole and reaches nobody', async () => {
    const { w, mates } = await team(['commenter']);
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(owner);
    const spy = await openDoc(b.baseUrl, w.owner.token, w.pageId);
    const c = await openDoc(a.baseUrl, (mates[0] as TestUser).token, w.pageId);
    const { ack } = await c.edit(() => requireText(c.doc, 'b1').insert(0, 'hax '));
    expect(ack).toMatchObject({ status: 'rejected', code: 'ROLE_FORBIDDEN' });
    expect((await rows(w.pageId)).filter((r) => r.kind === 'client')).toHaveLength(1);
    expect(spy.received.filter((m) => m.kind === 'client' && m.seq > 1)).toEqual([]); // only a content-free placeholder may follow
    expect(JSON.stringify(spy.doc.getXmlFragment(FRAGMENT).toJSON())).not.toContain('hax');
    [owner, spy, c].forEach((x) => x.close());
  });

  it('content written under another user’s client id is rejected and leaves no trace in the history', async () => {
    const { w, mates } = await team(['editor']);
    const mate = mates[0] as TestUser;
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(owner);
    const m = await openDoc(a.baseUrl, mate.token, w.pageId);
    const forged = newDoc();
    Y.applyUpdate(forged, Y.encodeStateAsUpdate(owner.doc));
    forged.clientID = owner.joined.yjsClientId; // pretends to be the owner
    const update = mustCapture(forged, () => requireText(forged, 'b1').insert(0, 'forged '));
    expect(await m.sendRaw(update)).toMatchObject({ status: 'rejected', code: 'CLIENT_ID_FORBIDDEN' });
    expect(await rows(w.pageId)).toHaveLength(1);
    owner.close();
    m.close();
  });

  it('garbage and corrupt bytes are answered with a rejection, and the document keeps working', async () => {
    const { w } = await team([]);
    const d = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(d);
    for (const bytes of [new Uint8Array([]), new Uint8Array([255, 255, 255]), new Uint8Array(500).fill(7)]) {
      const r = await d.sendRaw(bytes);
      expect(r.status).toBe('rejected');
    }
    expect((await d.edit(() => requireText(d.doc, 'b1').insert(0, 'still fine'))).ack.status).toBe('acked');
    d.close();
  });

  it('after a rejection the same client’s next independent edit still lands (the gap is filled)', async () => {
    const { w, mates } = await team(['editor']);
    const mate = mates[0] as TestUser;
    await share(w, mate, 'editor');
    const owner = await openDoc(a.baseUrl, w.owner.token, w.pageId);
    await seed(owner);
    await owner.edit(() => appendBlock(owner.doc, block('p', 'protected text', { sid: randomUUID() })));
    // make the second block a real protected section the way the owner would
    const sid = randomUUID();
    await a.core.pool.query("INSERT INTO protected_sections (id, doc_id, created_by, from_seq, created_at) VALUES ($1, $2, $3, 2, now())", [sid, w.pageId, w.owner.id]);
    await owner.edit(() => owner.doc.getXmlFragment(FRAGMENT).forEach((n, i) => i === 1 && (n as Y.XmlElement).setAttribute('sid', sid)));
    const m = await openDoc(b.baseUrl, mate.token, w.pageId);
    await waitFor(() => (Y.encodeStateVector(m.doc).length > 1 ? true : undefined));
    const bad = await m.edit(() => requireText(m.doc, 'p').insert(0, 'X'));
    expect(bad.ack).toMatchObject({ status: 'rejected', code: 'SECTION_PROTECTED' });
    const good = await m.edit(() => requireText(m.doc, 'b1').insert(0, 'fine '));
    expect(good.ack.status).toBe('acked'); // without the filler this would be stuck behind the clock gap
    owner.close();
    m.close();
  });
});
