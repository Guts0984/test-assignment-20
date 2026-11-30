import { describe, expect, it, vi } from 'vitest';
import { EVENTS } from '@docs/shared/protocol/events';
import { memoryStore } from '@docs/shared/sync-client/testing/fake-server';
import type { SocketManager } from '@/shared/socket';
import { createDocSession } from './doc-session';

const docId = '0b6d6a52-5b0e-4c1c-9d3e-2f3a4b5c6d7e';
const tabId = '1b6d6a52-5b0e-4c1c-9d3e-2f3a4b5c6d7e';
const joined = { ok: true, docId, yjsClientId: 7, role: 'editor', directEditBanned: false, headSeq: 0, aclVersion: 0, epoch: 1, updates: [], peers: [] };

const fakeSocket = (reply: (event: string, n: number) => unknown) => {
  const handlers = new Map<string, (p: unknown) => void>();
  let n = 0;
  const socket: SocketManager = {
    fork: () => socket, start: () => undefined, stop: () => undefined, connected: () => true, id: () => 's', emit: () => undefined,
    ask: async (event) => reply(event, n++),
    on: (event, h) => { handlers.set(event, h); return () => handlers.delete(event); },
    onConnect: () => () => undefined, onDisconnect: () => () => undefined,
  };
  return { socket, push: (event: string, p: unknown) => handlers.get(event)?.(p), asked: () => n };
};
const open = async (f: ReturnType<typeof fakeSocket>) => {
  const s = createDocSession({ docId, tabId, socket: f.socket, store: memoryStore(), onThreads: () => undefined });
  await s.start();
  return s;
};
const status = (s: Awaited<ReturnType<typeof open>>, want: string) => vi.waitFor(() => expect(s.view().status).toBe(want), { timeout: 3000 });

describe('document session', () => {
  it('is ready once joined, with the role the server gave', async () => {
    const s = await open(fakeSocket(() => joined));
    await status(s, 'ready');
    expect(s.view()).toMatchObject({ role: 'editor', saveState: 'saved', canEditOffline: true });
    s.stop();
  });

  it('asks again after a temporary refusal instead of giving the page up', async () => {
    const f = fakeSocket((_e, n) => (n < 2 ? { ok: false, code: 'INTERNAL', message: 'busy' } : joined));
    const s = await open(f);
    await status(s, 'ready');
    expect(f.asked()).toBe(3);
    s.stop();
  });

  it('a page that does not exist for this person is final', async () => {
    const f = fakeSocket(() => ({ ok: false, code: 'NOT_FOUND', message: 'x' }));
    const s = await open(f);
    await status(s, 'denied');
    expect(f.asked()).toBe(1);
    s.stop();
  });

  it('an answer that is not what the protocol says is not believed', async () => {
    const s = await open(fakeSocket(() => ({ ok: true, yjsClientId: 'seven', updates: 'none' })));
    await new Promise((r) => setTimeout(r, 30));
    expect(s.view().status).toBe('loading');
    s.stop();
  });

  it('on "revoked" it asks the server: a changed role continues, lost access ends the session', async () => {
    const replies: unknown[] = [joined, { ...joined, role: 'viewer' }, { ok: false, code: 'NOT_FOUND', message: 'x' }];
    const f = fakeSocket((_e, n) => replies[n]);
    const s = await open(f);
    await status(s, 'ready');
    f.push(EVENTS.revoked, { docId: 'other-doc' }); // not ours, and malformed
    expect(f.asked()).toBe(1);
    f.push(EVENTS.revoked, { docId });
    await vi.waitFor(() => expect(s.view().role).toBe('viewer'));
    expect(s.view().status).toBe('ready');
    f.push(EVENTS.revoked, { docId });
    await status(s, 'revoked');
    s.stop();
  });

  it('ignores malformed broadcasts', async () => {
    const f = fakeSocket(() => joined);
    const s = await open(f);
    await status(s, 'ready');
    f.push(EVENTS.broadcast, { docId, seq: -1, update: 'nope' });
    f.push(EVENTS.broadcast, null);
    expect(s.engine.lastSeq()).toBe(0);
    s.stop();
  });
});

describe('leaving a document', () => {
  const type = (s: Awaited<ReturnType<typeof open>>, text: string) => {
    const doc = s.engine.getDoc();
    doc.transact(() => doc.getText('x').insert(0, text), 'typing');
  };

  it('still sends what was typed last before it leaves, and only then is done', async () => {
    const sent: string[] = [];
    const f = fakeSocket((event) => {
      sent.push(event);
      return event === EVENTS.update ? { status: 'acked', clientUpdateId: tabId, seq: 1, duplicate: false } : joined;
    });
    const s = await open(f);
    await status(s, 'ready');
    type(s, 'last words'); // the batch window has not ended yet
    await s.stop();
    expect(sent).toContain(EVENTS.update);
    expect(s.engine.outbox()).toHaveLength(0);
  });

  it('writes nothing to this device after it is done, so it cannot overwrite the next session', async () => {
    const store = memoryStore();
    let saves = 0;
    const counted = { load: store.load, save: async (p: Parameters<typeof store.save>[0]) => { saves += 1; await store.save(p); } };
    const f = fakeSocket(() => joined);
    const s = createDocSession({ docId, tabId, socket: f.socket, store: counted, onThreads: () => undefined });
    await s.start();
    await status(s, 'ready');
    await s.stop();
    const before = saves;
    type(s, 'a ghost');
    s.engine.flush();
    await new Promise((r) => setImmediate(r));
    expect(saves).toBe(before);
  });
});
