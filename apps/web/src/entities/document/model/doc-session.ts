import * as Y from 'yjs';
import type { Role } from '@docs/shared/access/roles';
import { EVENTS, type Peer } from '@docs/shared/protocol/events';
import { createSyncEngine, type SyncEngine } from '@docs/shared/sync-client/engine';
import type { CatchUp, JoinResult, SaveState, SendResult, Store, Transport } from '@docs/shared/sync-client/types';
import type { SocketManager } from '@/shared/socket';

export type DocStatus = 'loading' | 'ready' | 'revoked' | 'denied';

export type DocView = {
  readonly status: DocStatus;
  /** The local copy (IndexedDB) has been read: the editor can show text even before the server answers. */
  readonly loaded: boolean;
  readonly saveState: SaveState;
  readonly rejectedCount: number;
  /** Edits written locally that the server has not confirmed yet. */
  readonly outboxSize: number;
  /** True when this tab already has a server-assigned author id, so it may edit even before it reconnects. */
  readonly canEditOffline: boolean;
  readonly role: Role | undefined;
  readonly directEditBanned: boolean;
  readonly peers: readonly Peer[];
  /** Increments when the editor must rebind to a new local document (after a rejection was rolled back). */
  readonly generation: number;
  readonly epochSeen: number;
};

type Wire<T> = T & { ok?: boolean; code?: string };
type JoinWire = Wire<{ yjsClientId: number; role: Role; directEditBanned: boolean; headSeq: number; epoch: number; state?: ArrayBuffer | Uint8Array; updates: { seq: number; update: ArrayBuffer | Uint8Array }[] }>;
type SyncWire = Wire<{ headSeq: number; state?: ArrayBuffer | Uint8Array; updates: { seq: number; update: ArrayBuffer | Uint8Array }[] }>;
type AckWire = { ok?: boolean; code?: string; status?: string; seq?: number; duplicate?: boolean; message?: string; retryAfterMs?: number };

const bytes = (b: ArrayBuffer | Uint8Array): Uint8Array => (b instanceof Uint8Array ? b : new Uint8Array(b));

export type DocSessionDeps = {
  readonly docId: string;
  readonly tabId: string;
  readonly socket: SocketManager;
  readonly store: Store;
  /** Called when comment threads changed on the server (so the sidebar refetches). */
  readonly onThreads: () => void;
};

/**
 * One open document: the shared sync engine bound to the shared socket. Everything the UI needs about
 * the session (save state, role, peers) is derived from server acknowledgements and join results.
 */
export const createDocSession = (d: DocSessionDeps) => {
  let view: DocView = { status: 'loading', loaded: false, saveState: 'offline', rejectedCount: 0, outboxSize: 0, canEditOffline: false, role: undefined, directEditBanned: false, peers: [], generation: 0, epochSeen: 0 };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<DocView>): void => {
    view = { ...view, ...patch };
    listeners.forEach((l) => l());
  };
  const peers = new Map<string, Peer>();
  const publishPeers = (): void => set({ peers: [...peers.values()] });

  const transport: Transport = {
    join: async (lastSeq): Promise<JoinResult> => {
      const r = await d.socket.ask<JoinWire>(EVENTS.join, { docId: d.docId, tabId: d.tabId, lastSeq });
      if (r.ok === false) {
        set({ status: r.code === 'ACCESS_REVOKED' ? 'revoked' : 'denied' });
        return { ok: false, code: r.code ?? 'ERROR' };
      }
      set({ role: r.role, directEditBanned: r.directEditBanned, epochSeen: Math.max(view.epochSeen, r.epoch) });
      return {
        ok: true, yjsClientId: r.yjsClientId, role: r.role, directEditBanned: r.directEditBanned, headSeq: r.headSeq,
        ...(r.state ? { state: bytes(r.state) } : {}),
        updates: r.updates.map((u) => ({ seq: u.seq, update: bytes(u.update) })),
      };
    },
    send: async (e): Promise<SendResult> => {
      const r = await d.socket.ask<AckWire>(EVENTS.update, { docId: d.docId, clientUpdateId: e.clientUpdateId, update: e.update }, 5000);
      if (r.ok === false) throw new Error(`refused: ${r.code}`);
      if (r.status === 'acked') return { status: 'acked', seq: r.seq ?? 0, duplicate: r.duplicate ?? false };
      if (r.status === 'rejected') return { status: 'rejected', code: r.code ?? 'REJECTED', message: r.message ?? '' };
      return { status: 'retry', code: r.code ?? 'RETRY', retryAfterMs: r.retryAfterMs ?? 200 };
    },
    catchUp: async (fromSeq): Promise<CatchUp> => {
      const r = await d.socket.ask<SyncWire>(EVENTS.sync, { docId: d.docId, fromSeq });
      if (r.ok === false) return { ok: false, code: r.code ?? 'ERROR' };
      return { ok: true, headSeq: r.headSeq, ...(r.state ? { state: bytes(r.state) } : {}), updates: r.updates.map((u) => ({ seq: u.seq, update: bytes(u.update) })) };
    },
  };

  const refresh = (): void => set({ saveState: engine.saveState(), rejectedCount: engine.rejected().length, outboxSize: engine.outbox().length, canEditOffline: engine.clientId() !== undefined });
  const engine: SyncEngine = createSyncEngine(
    {
      transport, store: d.store, newId: () => crypto.randomUUID(), batchMs: 30, retryMs: 250,
      timers: { after: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, now: () => Date.now() },
    },
    { onReplaced: () => set({ generation: view.generation + 1 }), onChange: refresh },
  );

  const join = (): void => {
    void engine.connected().then(
      (r) => {
        // "ready" only once the join result has been applied: the editor must start from the server's document and author id
        if (r.ok) set({ status: 'ready' });
        else if (view.status === 'loading') set({ status: 'denied' });
        refresh();
      },
      () => undefined, // a failed join request already dropped the connection; the next connect joins again
    );
  };

  const offs: (() => void)[] = [];
  const mine = <T extends { docId: string }>(fn: (m: T) => void) => (m: T): void => {
    if (m.docId === d.docId) fn(m);
  };

  return {
    engine,
    view: (): DocView => view,
    subscribe: (fn: () => void): (() => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start: async (): Promise<Y.Doc> => {
      const doc = await engine.start();
      offs.push(
        d.socket.onConnect(join),
        d.socket.onDisconnect(() => {
          engine.disconnected();
          peers.clear();
          publishPeers();
          refresh();
        }),
        d.socket.on(EVENTS.broadcast, mine((m: { docId: string; seq: number; update: ArrayBuffer | Uint8Array; epoch: number }) => {
          set({ epochSeen: Math.max(view.epochSeen, m.epoch) });
          engine.onBroadcast({ seq: m.seq, update: bytes(m.update) });
        })),
        d.socket.on(EVENTS.head, mine((m: { docId: string; seq: number }) => engine.onHead(m.seq))),
        d.socket.on(EVENTS.revoked, mine(() => set({ status: 'revoked' }))),
        d.socket.on(EVENTS.leaseChanged, mine((m: { docId: string; epoch: number }) => set({ epochSeen: Math.max(view.epochSeen, m.epoch) }))),
        d.socket.on(EVENTS.threads, mine(() => d.onThreads())),
        d.socket.on(EVENTS.peers, mine((m: { docId: string; peers: Peer[] }) => {
          peers.clear();
          m.peers.forEach((p) => peers.set(p.socketId, p));
          publishPeers();
        })),
        d.socket.on(EVENTS.presence, mine((m: { docId: string; peer: Peer }) => {
          peers.set(m.peer.socketId, m.peer);
          publishPeers();
        })),
        d.socket.on(EVENTS.left, mine((m: { docId: string; socketId: string }) => {
          peers.delete(m.socketId);
          publishPeers();
        })),
      );
      set({ loaded: true });
      if (d.socket.connected()) join();
      refresh();
      return doc;
    },
    socketId: (): string | undefined => d.socket.id(),
    sendCursor: (cursor: { anchor: string; head: string } | null): void => d.socket.emit(EVENTS.presence, { docId: d.docId, cursor }),
    stop: (): void => {
      engine.flush();
      engine.stop();
      offs.forEach((f) => f());
      d.socket.emit(EVENTS.leave, { docId: d.docId });
    },
  };
};

export type DocSession = ReturnType<typeof createDocSession>;
