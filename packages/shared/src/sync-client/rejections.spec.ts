import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, captureUpdate, cloneDoc, fragmentOf, requireText } from '../doc/build';
import { plainText, readBlocks } from '../doc/model';
import { MARK_INSERT } from '../doc/schema';
import { createSyncEngine, type SyncEngine } from './engine';
import { createFakeServer, manualTimers, memoryStore } from './testing/fake-server';

const content = (d: Y.Doc): string => readBlocks(fragmentOf(d)).map(plainText).join('|');

const open = async (server: ReturnType<typeof createFakeServer>, userId: string, store = memoryStore(), opts: { maxUpdateBytes?: number; online?: boolean } = {}) => {
  const clock = manualTimers();
  let reachable = opts.online ?? true;
  const holder: { engine?: SyncEngine } = {};
  const transport = server.transportFor(userId, (m) => holder.engine?.onBroadcast(m), () => reachable);
  const engine = createSyncEngine(
    { transport, store, timers: clock.timers, newId: randomUUID, batchMs: 5, retryMs: 10, maxUpdateBytes: opts.maxUpdateBytes ?? 100_000 },
    { onReplaced: () => undefined, onChange: () => undefined, onNeedsJoin: () => void holder.engine?.connected() },
  );
  holder.engine = engine;
  await engine.start();
  if (reachable) await engine.connected();
  return {
    engine, store,
    edit: async (fn: (d: Y.Doc) => void) => { engine.getDoc().transact(() => fn(engine.getDoc()), 'local'); engine.flush(); await clock.advance(1); },
    offline: () => { reachable = false; engine.disconnected(); },
    online: async () => { reachable = true; await engine.connected(); },
    settle: async () => {
      for (let i = 0; i < 80; i++) {
        await clock.advance(20);
        if (engine.saveState() === 'saved' && engine.outbox().length === 0) return;
      }
      throw new Error(`stuck: ${engine.saveState()} ${engine.outbox().map((e) => e.state).join()}`);
    },
  };
};
const seed = (server: ReturnType<typeof createFakeServer>) => {
  const u = captureUpdate(server.doc, () => { appendBlock(server.doc, block('a', 'alpha')); appendBlock(server.doc, block('b', 'beta')); });
  if (u) server.ownerEdit(u);
};
const setup = async (opts: Parameters<typeof open>[3] = {}) => {
  const server = createFakeServer();
  seed(server);
  return { server, c: await open(server, 'u', memoryStore(), opts) };
};

describe('after a refusal the tab goes on', () => {
  it('a paste that is too large is refused, and what was typed before and after it is kept', async () => {
    const { server, c } = await setup({ maxUpdateBytes: 2000 });
    c.offline();
    await c.edit((d) => requireText(d, 'a').insert(0, 'one '));
    await c.edit((d) => requireText(d, 'b').insert(0, 'x'.repeat(5000)));
    await c.edit((d) => requireText(d, 'a').insert(0, 'two '));
    await c.online();
    await c.settle();
    expect(content(server.doc)).toBe('two one alpha|beta');
    expect(content(c.engine.getDoc())).toBe(content(server.doc));
    expect(c.engine.rejected().map((r) => r.code)).toEqual(['UPDATE_TOO_LARGE']);
    expect(Math.max(...server.log.map((l) => l.update.byteLength))).toBeLessThan(2000); // it was never sent
  });

  it('a refusal without a placeholder (page in the trash) does not block the tab once access is back, not even after a reload', async () => {
    const { server, c } = await setup();
    await c.edit((d) => requireText(d, 'a').insert(0, 'kept '));
    await c.settle();
    server.setRevoked(true);
    await c.edit((d) => requireText(d, 'a').insert(0, 'lost '));
    await c.settle();
    expect(c.engine.rejected().map((r) => r.code)).toEqual(['ACCESS_REVOKED']);
    server.setRevoked(false);
    await c.edit((d) => requireText(d, 'a').insert(0, 'again '));
    await c.settle();
    expect(content(server.doc)).toBe('again kept alpha|beta');
    const reloaded = await open(server, 'u', c.store);
    await reloaded.edit((d) => requireText(d, 'b').insert(0, 'new '));
    await reloaded.settle();
    expect(content(server.doc)).toBe('again kept alpha|new beta');
  });

  it('edits made after a reload without a network carry the registered author id (not one Yjs made up) and arrive once', async () => {
    const { server, c } = await setup();
    await c.edit((d) => requireText(d, 'a').insert(0, 'online '));
    await c.settle();
    const id = c.engine.clientId();
    c.offline();
    await c.edit((d) => requireText(d, 'a').insert(0, 'offline '));
    const again = await open(server, 'u', c.store, { online: false });
    expect(again.engine.getDoc().clientID).toBe(id);
    await again.edit((d) => requireText(d, 'a').insert(0, 'reloaded '));
    await again.online();
    await again.settle();
    expect(again.engine.rejected()).toEqual([]);
    expect(content(server.doc)).toBe('reloaded offline online alpha|beta');
  });

  it('keeps its author id after a rejection was rolled back', async () => {
    const { server, c } = await setup();
    c.offline();
    server.setBanned(true);
    await c.edit((d) => requireText(d, 'a').insert(0, 'no '));
    await c.edit((d) => requireText(d, 'b').insert(0, 'no '));
    await c.online();
    await c.settle();
    expect(c.engine.getDoc().clientID).toBe(c.engine.clientId());
    server.setBanned(false);
    await c.edit((d) => requireText(d, 'b').insert(0, 'yes '));
    await c.settle();
    expect(content(server.doc)).toBe('alpha|yes beta');
  });
});

describe('an acknowledged edit is never one that vanished', () => {
  it('text typed next to refused text is kept, in its place', async () => {
    const { server, c } = await setup();
    c.offline();
    server.setBanned(true);
    const mine = (d: Y.Doc, at: number, t: string) => requireText(d, 'a').insert(at, t, { [MARK_INSERT]: { sid: '00000000-0000-4000-8000-000000000001', author: 'u' } });
    await c.edit((d) => requireText(d, 'a').insert(2, 'DIRECT'));
    await c.edit((d) => mine(d, 8, 'after'));
    await c.edit((d) => mine(d, 2, 'before'));
    await c.online();
    await c.settle();
    expect(content(server.doc)).toBe('albeforeafterpha|beta');
    expect(content(c.engine.getDoc())).toBe(content(server.doc));
    expect(c.engine.rejected().map((r) => r.code)).toEqual(['DIRECT_EDIT_BANNED']);
  });

  it('a suggestion in a block that was refused is refused and reported, not confirmed and lost', async () => {
    const { server, c } = await setup();
    c.offline();
    server.setBanned(true);
    await c.edit((d) => appendBlock(d, block('new', 'DIRECT')));
    await c.edit((d) => requireText(d, 'new').insert(3, 'SUGGESTED', { [MARK_INSERT]: { sid: '00000000-0000-4000-8000-000000000001', author: 'u' } }));
    await c.online();
    await c.settle();
    expect(c.engine.rejected().map((r) => r.code)).toEqual(['DIRECT_EDIT_BANNED', 'DEPENDS_ON_REJECTED']);
    expect(content(server.doc)).toBe('alpha|beta');
    expect(content(c.engine.getDoc())).toBe('alpha|beta');
  });

  it('a suggestion elsewhere, made after the refused edit, is kept', async () => {
    const { server, c } = await setup();
    c.offline();
    server.setBanned(true);
    await c.edit((d) => requireText(d, 'a').insert(5, 'DIRECT'));
    await c.edit((d) => requireText(d, 'b').insert(4, 'S', { [MARK_INSERT]: { sid: '00000000-0000-4000-8000-000000000001', author: 'u' } }));
    await c.online();
    await c.settle();
    expect(content(server.doc)).toBe('alpha|betaS');
    expect(c.engine.rejected().map((r) => r.code)).toEqual(['DIRECT_EDIT_BANNED']);
  });

  it('an update already in the document as an empty placeholder is not answered "covered"', async () => {
    const { server, c } = await setup();
    c.offline();
    server.setBanned(true);
    const ghost = cloneDoc(c.engine.getDoc());
    ghost.clientID = c.engine.clientId() ?? 0;
    const u = captureUpdate(ghost, () => requireText(ghost, 'a').insert(0, 'ghost'));
    const t = server.transportFor('u', () => undefined, () => true);
    const send = (id: string) => t.send({ clientUpdateId: id, update: u as Uint8Array, abandoned: false });
    expect((await send(randomUUID())).status).toBe('rejected');
    server.setBanned(false);
    expect(await send(randomUUID())).toMatchObject({ status: 'rejected', code: 'DEPENDS_ON_REJECTED' });
  });
});
