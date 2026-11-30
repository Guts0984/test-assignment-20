import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import * as Y from 'yjs';
import { fragmentOf, requireText } from '@docs/shared/doc/build';
import { plainText, readBlocks } from '@docs/shared/doc/model';
import { createSyncEngine, type SyncEngine } from '@docs/shared/sync-client/engine';
import { memoryStore } from '@docs/shared/sync-client/testing/fake-server';
import type { CatchUp, JoinResult, OutboxEntry, SendResult, Transport } from '@docs/shared/sync-client/types';
import { createOwnUndo } from '@docs/shared/undo/own-undo';

const LOCAL = { who: 'local-edit' };
let counter = 0;

export type PeerOptions = {
  /** Base urls of the api copies a reconnecting client may land on (nginx would pick one at random). */
  readonly urls: () => readonly string[];
  readonly token: string;
  readonly docId: string;
  readonly tabId?: string;
  /** The block this peer types into. */
  readonly bid?: string;
  readonly store?: ReturnType<typeof memoryStore>;
  readonly firstUrl?: number;
  readonly maxUpdateBytes?: number;
};

export type PeerEvent = { readonly at: number; readonly seq: number; readonly kind: 'client' | 'server'; readonly authorId: string; readonly update: Uint8Array };

export type Peer = {
  readonly tabId: string;
  readonly engine: SyncEngine;
  readonly type: (pos: number, text: string) => void;
  readonly del: (pos: number, n: number) => void;
  readonly format: (from: number, len: number) => void;
  readonly undo: () => boolean;
  /** Forgets what can be undone (e.g. the setup edits), so undo only touches what the test does next. */
  readonly clearUndo: () => void;
  readonly editBlock: (fn: (doc: Y.Doc) => void) => void;
  readonly goOffline: () => void;
  readonly goOnline: () => void;
  /** Cuts the connection; the peer then reconnects by itself, possibly to another copy. */
  readonly drop: () => void;
  readonly text: () => string;
  readonly json: () => unknown;
  readonly outbox: () => readonly OutboxEntry[];
  readonly rejected: () => readonly OutboxEntry[];
  /** Every update this peer saw acknowledged, with its id. */
  readonly acked: () => readonly { id: string; update: Uint8Array }[];
  readonly events: () => readonly PeerEvent[];
  readonly connectedTo: () => string | undefined;
  /** The last reason a connection attempt failed, to explain a peer that will not settle. */
  readonly lastError: () => string | undefined;
  /** Timestamped connection events, newest last (kept short): explains a peer that will not settle. */
  readonly trace: () => readonly string[];
  readonly revoked: () => boolean;
  readonly close: () => void;
};

const real = {
  after: (fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
  now: () => Date.now(),
};

/** A real client: socket + shared sync engine + own-undo, failing over between api copies on its own. */
export const createPeer = async (o: PeerOptions): Promise<Peer> => {
  const tabId = o.tabId ?? randomUUID();
  const bid = o.bid ?? 'b1';
  const store = o.store ?? memoryStore();
  let socket: Socket | undefined;
  let url: string | undefined;
  let blocked = false;
  let closed = false;
  let wasRevoked = false;
  let lastError: string | undefined;
  const trace: string[] = [];
  const note = (m: string): void => {
    trace.push(`${Date.now() % 100000} ${m}`);
    if (trace.length > 14) trace.shift();
  };
  let next = (o.firstUrl ?? counter++) | 0;
  let undo: ReturnType<typeof createOwnUndo> | undefined;
  const acked: { id: string; update: Uint8Array }[] = [];
  const events: PeerEvent[] = [];

  const need = (): Socket => {
    if (!socket?.connected) throw new Error('not connected');
    return socket;
  };
  /** An unanswered request means this copy is gone or frozen: drop the connection so the client fails over to another copy. */
  const ask = async <T>(event: string, payload: unknown, ms = 3000): Promise<T> => {
    const s = need();
    try {
      return (await s.timeout(ms).emitWithAck(event, payload)) as T;
    } catch (e) {
      if (socket === s && /timed out/.test(String(e))) s.io.engine.close();
      throw e;
    }
  };

  const transport: Transport = {
    join: async (lastSeq, yjsClientId) => {
      const r = await ask<{ ok: boolean; code?: string; yjsClientId: number; role: never; directEditBanned: boolean; headSeq: number; state?: Uint8Array; updates: { seq: number; update: Uint8Array }[] }>('doc:join', { docId: o.docId, tabId, lastSeq, yjsClientId: yjsClientId ?? null });
      if (!r.ok) return { ok: false, code: r.code ?? 'ERROR' } satisfies JoinResult;
      return { ok: true, yjsClientId: r.yjsClientId, role: r.role, directEditBanned: r.directEditBanned, headSeq: r.headSeq, ...(r.state ? { state: new Uint8Array(r.state) } : {}), updates: r.updates.map((u) => ({ seq: u.seq, update: new Uint8Array(u.update) })) };
    },
    send: async (e) => {
      const r = await ask<{ ok?: boolean; code?: string; status?: string; seq?: number; duplicate?: boolean; message?: string; placeholder?: boolean; retryAfterMs?: number }>('doc:update', { docId: o.docId, clientUpdateId: e.clientUpdateId, update: e.update, abandoned: e.abandoned }, 4000);
      if (r.ok === false) throw new Error(`refused: ${r.code}`);
      if (r.status === 'acked') {
        acked.push({ id: e.clientUpdateId, update: e.update });
        return { status: 'acked', seq: r.seq ?? 0, duplicate: r.duplicate ?? false } satisfies SendResult;
      }
      if (r.status === 'rejected') return { status: 'rejected', code: r.code ?? 'REJECTED', message: r.message ?? '', placeholder: r.placeholder ?? false };
      return { status: 'retry', code: r.code ?? 'RETRY', retryAfterMs: r.retryAfterMs ?? 200 };
    },
    catchUp: async (fromSeq) => {
      const r = await ask<{ ok: boolean; code?: string; headSeq: number; state?: Uint8Array; updates: { seq: number; update: Uint8Array }[] }>('doc:sync', { docId: o.docId, fromSeq });
      if (!r.ok) return { ok: false, code: r.code ?? 'ERROR' } satisfies CatchUp;
      return { ok: true, headSeq: r.headSeq, ...(r.state ? { state: new Uint8Array(r.state) } : {}), updates: r.updates.map((u) => ({ seq: u.seq, update: new Uint8Array(u.update) })) };
    },
  };

  const engine = createSyncEngine(
    { transport, store, timers: real, newId: randomUUID, batchMs: 15, retryMs: 150, maxUpdateBytes: o.maxUpdateBytes ?? 262_144 },
    { onNeedsJoin: () => void engine.connected().catch(() => undefined), onReplaced: (d) => (undo = createOwnUndo(fragmentOf(d), LOCAL)), onChange: () => undefined },
  );
  undo = createOwnUndo(fragmentOf(await engine.start()), LOCAL);

  let reconnectTimer: NodeJS.Timeout | undefined;
  const reconnect = (delay: number): void => {
    if (closed || blocked || reconnectTimer) return; // one pending attempt at a time
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, delay + Math.floor(Math.random() * 150));
  };

  const connect = (): void => {
    if (closed || blocked) return;
    const urls = o.urls();
    if (urls.length === 0) return reconnect(300);
    url = urls[next++ % urls.length] as string;
    const old = socket;
    socket = undefined;
    old?.removeAllListeners();
    old?.close();
    note(`connect -> ${url.slice(-5)}`);
    const s = io(url, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token: o.token } });
    socket = s;
    const current = (): boolean => socket === s;
    s.on('connect', () => {
      if (!current()) return;
      note('socket up, joining');
      void engine.connected().then(
        (r) => {
          note(r.ok ? 'joined' : `join refused ${r.code}`);
          if (!r.ok && current()) {
            lastError = `join refused: ${r.code}`;
            s.close();
          }
        },
        (e: unknown) => {
          note(`join error ${e instanceof Error ? e.message : String(e)} current=${current()}`);
          if (!current()) return;
          lastError = `join failed: ${e instanceof Error ? e.message : String(e)}`; // e.g. the copy froze: try another one
          s.close();
        },
      );
    });
    s.on('disconnect', (reason) => {
      note(`disconnect ${reason} current=${current()}`);
      if (!current()) return;
      engine.disconnected();
      reconnect(100);
    });
    s.on('connect_error', (e) => {
      note(`connect_error ${e.message}`);
      if (!current()) return;
      lastError = `connect_error: ${e.message}`;
      reconnect(250);
    });
    s.on('doc:updated', (m: { seq: number; kind: 'client' | 'server'; authorId: string; update: Uint8Array }) => {
      if (!current()) return;
      const update = new Uint8Array(m.update);
      events.push({ at: Date.now(), seq: m.seq, kind: m.kind, authorId: m.authorId, update });
      engine.onBroadcast({ seq: m.seq, update });
    });
    s.on('doc:head', (m: { seq: number }) => current() && engine.onHead(m.seq));
    s.on('doc:revoked', () => {
      if (!current()) return;
      wasRevoked = true;
      blocked = true; // a revoked client does not keep trying to come back
      s.close();
    });
  };

  const peer: Peer = {
    tabId,
    engine,
    editBlock: (fn) => {
      const d = engine.getDoc();
      d.transact(() => fn(d), LOCAL);
    },
    type: (pos, text) => peer.editBlock((d) => {
      const t = requireText(d, bid);
      t.insert(Math.min(pos, t.length), text);
    }),
    del: (pos, n) => peer.editBlock((d) => {
      const t = requireText(d, bid);
      if (t.length === 0) return;
      const p = Math.min(pos, t.length - 1);
      t.delete(p, Math.min(n, t.length - p));
    }),
    format: (from, len) => peer.editBlock((d) => {
      const t = requireText(d, bid);
      if (t.length > 0) t.format(Math.min(from, t.length - 1), Math.max(1, len), { bold: {} });
    }),
    undo: () => {
      const u = undo;
      if (!u?.canUndo()) return false;
      u.undo();
      return true;
    },
    clearUndo: () => undo?.clear(),
    goOffline: () => {
      blocked = true;
      const s = socket;
      socket = undefined;
      s?.removeAllListeners();
      s?.close();
      engine.disconnected();
    },
    goOnline: () => {
      blocked = false;
      connect();
    },
    drop: () => {
      socket?.io.engine.close();
    },
    text: () => readBlocks(fragmentOf(engine.getDoc())).map(plainText).join('|'),
    json: () => fragmentOf(engine.getDoc()).toJSON(),
    outbox: () => engine.outbox(),
    rejected: () => engine.rejected(),
    acked: () => acked,
    events: () => events,
    connectedTo: () => (socket?.connected ? url : undefined),
    lastError: () => lastError,
    trace: () => trace,
    revoked: () => wasRevoked,
    close: () => {
      closed = true;
      engine.stop();
      socket?.close();
    },
  };
  connect();
  return peer;
};
