import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, captureUpdate, fragmentOf, requireBlock, requireText } from '../doc/build';
import { plainText, readBlocks } from '../doc/model';
import { createSyncEngine, type SyncEngine } from './engine';
import { createFakeServer, manualTimers, memoryStore } from './testing/fake-server';
import type { Store } from './types';

const content = (d: Y.Doc): string => readBlocks(fragmentOf(d)).map(plainText).join('|');

type Client = {
  readonly engine: SyncEngine;
  readonly doc: () => Y.Doc;
  readonly store: ReturnType<typeof memoryStore>;
  readonly offline: () => void;
  readonly online: () => Promise<void>;
  readonly edit: (fn: (d: Y.Doc) => void) => void;
  readonly settle: () => Promise<void>;
  readonly dropAcks: (v: boolean) => void;
};

const makeClient = async (server: ReturnType<typeof createFakeServer>, userId: string, store: Store & ReturnType<typeof memoryStore> = memoryStore()): Promise<Client> => {
  const clock = manualTimers();
  let reachable = true;
  let loseAcks = false;
  // The engine and its transport reference each other (broadcasts flow back in), so the engine is bound after the transport.
  const holder: { engine?: SyncEngine } = {};
  const real = server.transportFor(userId, (m) => holder.engine?.onBroadcast(m), () => reachable);
  const transport = { ...real, send: async (e: Parameters<typeof real.send>[0]) => {
    const r = await real.send(e);
    if (loseAcks) throw new Error('ack lost'); // the server committed, the client never heard
    return r;
  } };
  const engine = createSyncEngine({ transport, store, timers: clock.timers, newId: randomUUID, batchMs: 5, retryMs: 10, maxUpdateBytes: 1_000_000 }, { onReplaced: () => undefined, onChange: () => undefined, onNeedsJoin: () => void holder.engine?.connected() });
  holder.engine = engine;
  await engine.start();
  await engine.connected();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 60; i++) {
      await clock.advance(20);
      if (engine.saveState() !== 'unsaved' && engine.outbox().length === 0) return;
    }
    throw new Error(`did not settle: ${JSON.stringify(engine.outbox().map((e) => e.state))}`);
  };
  return {
    engine, store, settle,
    doc: () => engine.getDoc(),
    offline: () => {
      reachable = false;
      engine.disconnected();
    },
    online: async () => {
      reachable = true;
      await engine.connected();
    },
    edit: (fn) => {
      engine.getDoc().transact(() => fn(engine.getDoc()), 'local');
    },
    dropAcks: (v) => {
      loseAcks = v;
    },
  };
};

const seed = (server: ReturnType<typeof createFakeServer>) => {
  const u = captureUpdate(server.doc, () => {
    appendBlock(server.doc, block('a', 'alpha'));
    appendBlock(server.doc, block('b', 'beta'));
  });
  if (u) server.ownerEdit(u);
};

describe('sync engine', () => {
  it('says "saved" only after the server has acknowledged, never before', async () => {
    const server = createFakeServer();
    seed(server);
    const c = await makeClient(server, 'u1');
    expect(c.engine.saveState()).toBe('saved');
    c.edit((d) => requireText(d, 'a').insert(5, '!'));
    expect(c.engine.saveState()).toBe('unsaved');
    await c.settle();
    expect(c.engine.saveState()).toBe('saved');
    expect(content(server.doc)).toBe('alpha!|beta');
    expect(c.engine.outbox()).toHaveLength(0);
  });

  it('keeps offline edits across a reload and sends them once when the network returns', async () => {
    const server = createFakeServer();
    seed(server);
    const store = memoryStore();
    const first = await makeClient(server, 'u1', store);
    first.offline();
    first.edit((d) => requireText(d, 'a').insert(0, 'offline '));
    first.engine.flush();
    await first.settle().catch(() => undefined); // cannot settle while offline
    expect(first.engine.saveState()).toBe('offline');
    await new Promise((r) => setImmediate(r));

    const reloaded = await makeClient(server, 'u1', store); // a new tab session reads the same local store
    expect(content(reloaded.doc())).toContain('offline alpha');
    await reloaded.settle();
    expect(content(server.doc)).toBe('offline alpha|beta');
    expect(server.log.filter((l) => l.clientUpdateId.length === 36).length).toBe(1); // sent once
  });

  it('a lost acknowledgement leads to a resend with the same id and no duplicate in the history', async () => {
    const server = createFakeServer();
    seed(server);
    const c = await makeClient(server, 'u1');
    c.dropAcks(true);
    c.edit((d) => requireText(d, 'a').insert(5, '?'));
    c.engine.flush();
    await new Promise((r) => setTimeout(r, 20));
    expect(content(server.doc)).toBe('alpha?|beta'); // committed even though the client has no ack
    expect(c.engine.saveState()).toBe('unsaved');
    c.dropAcks(false);
    await c.engine.connected();
    await c.settle();
    expect(server.log).toHaveLength(2); // the seed plus one edit
    expect(content(c.doc())).toBe(content(server.doc));
  });

  it('a rejected edit is rolled back, shown as rejected, and later edits still work', async () => {
    const server = createFakeServer();
    seed(server);
    const c = await makeClient(server, 'u1');
    server.setRole('u1', 'commenter');
    c.edit((d) => requireText(d, 'a').insert(0, 'nope '));
    await c.settle();
    expect(c.engine.rejected().map((e) => e.code)).toEqual(['ROLE_FORBIDDEN']);
    expect(content(c.doc())).toBe('alpha|beta'); // the refused text is gone locally too
    server.setRole('u1', 'editor');
    c.edit((d) => requireText(d, 'b').insert(4, '!'));
    await c.settle();
    expect(content(server.doc)).toBe('alpha|beta!');
    expect(content(c.doc())).toBe(content(server.doc));
  });

  it('keeps the allowed part when a section got protected while the author was offline', async () => {
    const server = createFakeServer();
    seed(server);
    const c1 = await makeClient(server, 'u1');
    const c2 = await makeClient(server, 'u2');
    c1.offline();
    c2.offline();
    c1.edit((d) => requireText(d, 'a').insert(5, ' one'));
    c1.engine.flush();
    c1.edit((d) => requireText(d, 'b').insert(4, ' one'));
    c1.engine.flush();
    c2.edit((d) => requireText(d, 'a').insert(0, 'two '));
    c2.engine.flush();
    await new Promise((r) => setImmediate(r));

    const sid = randomUUID();
    server.protect(sid);
    const owner = captureUpdate(server.doc, () => requireBlock(server.doc, 'a').setAttribute('sid', sid));
    if (owner) server.ownerEdit(owner); // the owner protects block "a" meanwhile

    await Promise.all([c1.online(), c2.online()]);
    await Promise.all([c1.settle(), c2.settle()]);
    expect(content(server.doc)).toBe('alpha|beta one'); // the allowed edit is in, the forbidden ones are not
    expect(c1.engine.rejected().map((e) => e.code)).toEqual(['SECTION_PROTECTED']);
    expect(c2.engine.rejected().map((e) => e.code)).toEqual(['SECTION_PROTECTED']);
    expect(content(c1.doc())).toBe(content(server.doc));
    expect(content(c2.doc())).toBe(content(server.doc));
    const ids = server.log.map((l) => l.clientUpdateId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('three clients typing with random disconnects always end up identical to the server (property)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ who: fc.integer({ min: 0, max: 2 }), kind: fc.constantFrom('type', 'delete', 'drop', 'back'), pos: fc.nat(20), ch: fc.constantFrom('a', 'b', 'c') }), { minLength: 5, maxLength: 40 }),
        async (ops) => {
          const server = createFakeServer();
          seed(server);
          const cs = await Promise.all([0, 1, 2].map((i) => makeClient(server, `u${i}`)));
          for (const op of ops) {
            const c = cs[op.who] as Client;
            if (op.kind === 'drop') c.offline();
            else if (op.kind === 'back') await c.online();
            else {
              c.edit((d) => {
                const t = requireText(d, 'a');
                if (op.kind === 'type') t.insert(Math.min(op.pos, t.length), op.ch);
                else if (t.length > 0) t.delete(Math.min(op.pos, t.length - 1), 1);
              });
              c.engine.flush();
            }
            await new Promise((r) => setImmediate(r));
          }
          for (const c of cs) await c.online();
          for (const c of cs) await c.settle();
          for (const c of cs) await c.engine.catchUp();
          for (const c of cs) expect(content(c.doc())).toBe(content(server.doc));
          const ids = server.log.map((l) => l.clientUpdateId);
          expect(new Set(ids).size).toBe(ids.length);
        },
      ),
      { numRuns: 25 },
    );
  });
});

