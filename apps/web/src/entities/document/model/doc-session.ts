import type { ZodType } from 'zod';
import type { Role } from '@docs/shared/access/roles';
import { EVENTS, broadcastSchema, headSchema, leftSchema, presenceBroadcastSchema, revokedSchema as docEventSchema, type Peer } from '@docs/shared/protocol/events';
import { createSyncEngine, type SyncEngine } from '@docs/shared/sync-client/engine';
import type { SaveState, Store, Transport } from '@docs/shared/sync-client/types';
import { publicEnv } from '@/shared/config';
import type { SocketManager } from '@/shared/socket';
import { newId } from '@/shared/lib';
import { orderedStore, settledWithin } from './ordered-store';
import { isFinalRefusal, joinReplySchema, syncReplySchema, updateReplySchema } from './wire';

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

export const INITIAL_VIEW: DocView = {
  status: 'loading', loaded: false, saveState: 'offline', rejectedCount: 0, outboxSize: 0, canEditOffline: false, role: undefined, directEditBanned: false, peers: [], generation: 0, epochSeen: 0,
};

export type DocSessionDeps = {
  readonly docId: string;
  readonly tabId: string;
  readonly socket: SocketManager;
  readonly store: Store;
  /** Called when comment threads changed on the server (so the sidebar refetches). */
  readonly onThreads: () => void;
};

const REJOIN_MS = 600;
/** How long a page that is being left keeps sending what was typed last. */
const LINGER_MS = 3000;

/**
 * One open document: the shared sync engine bound to the shared socket. Everything the UI needs about
 * the session (save state, role, peers) is derived from server acknowledgements and join results.
 */
export const createDocSession = (d: DocSessionDeps) => {
  let view = INITIAL_VIEW;
  let stopped = false;
  let rejoin: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<DocView>): void => {
    view = { ...view, ...patch };
    listeners.forEach((l) => l());
  };
  const store = orderedStore(d.store);
  const peers = new Map<string, Peer>();
  const publishPeers = (): void => set({ peers: [...peers.values()] });
  const ask = async <T>(event: string, payload: unknown, schema: ZodType<T>): Promise<T> => schema.parse(await d.socket.ask(event, payload));

  const transport: Transport = {
    join: async (lastSeq, yjsClientId) => {
      const r = await ask(EVENTS.join, { docId: d.docId, tabId: d.tabId, lastSeq, yjsClientId: yjsClientId ?? null }, joinReplySchema);
      if (!r.ok) return { ok: false, code: r.code };
      peers.clear();
      r.peers.forEach((p) => peers.set(p.socketId, p));
      set({ role: r.role, directEditBanned: r.directEditBanned, epochSeen: Math.max(view.epochSeen, r.epoch), peers: [...peers.values()] });
      return { ok: true, yjsClientId: r.yjsClientId, role: r.role, directEditBanned: r.directEditBanned, headSeq: r.headSeq, ...(r.state ? { state: r.state } : {}), updates: r.updates };
    },
    send: async (e) => {
      const r = await ask(EVENTS.update, { docId: d.docId, clientUpdateId: e.clientUpdateId, update: e.update, abandoned: e.abandoned }, updateReplySchema);
      if ('ok' in r) {
        if (!stopped) join(); // the server does not know this connection for this document any more: join again, then the update is resent
        throw new Error(`refused: ${r.code}`);
      }
      return r;
    },
    catchUp: async (fromSeq) => {
      const r = await ask(EVENTS.sync, { docId: d.docId, fromSeq }, syncReplySchema);
      return r.ok ? { ok: true, headSeq: r.headSeq, ...(r.state ? { state: r.state } : {}), updates: r.updates } : { ok: false, code: r.code };
    },
  };

  const refresh = (): void =>
    set({ saveState: engine.saveState(), rejectedCount: engine.rejected().length, outboxSize: engine.outbox().length, canEditOffline: engine.clientId() !== undefined });
  const engine: SyncEngine = createSyncEngine(
    {
      transport, store, newId, batchMs: 30, retryMs: 250, maxUpdateBytes: publicEnv.NEXT_PUBLIC_MAX_UPDATE_BYTES,
      timers: { after: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, now: () => Date.now() },
    },
    { onReplaced: () => set({ generation: view.generation + 1 }), onChange: refresh, onNeedsJoin: () => !stopped && join() },
  );

  const join = (): void => {
    clearTimeout(rejoin);
    void engine.connected().then(
      (r) => {
        if (stopped) return;
        // "ready" only once the join result has been applied: the editor must start from the server's document and author id
        if (r.ok) set({ status: 'ready' });
        else if (isFinalRefusal(r.code)) {
          engine.disconnected();
          set({ status: view.status === 'loading' ? 'denied' : 'revoked', peers: [] });
        } else rejoin = setTimeout(join, REJOIN_MS);
        refresh();
      },
      () => undefined, // a join that was never answered already dropped the connection; the next connect joins again
    );
  };

  const offs: (() => void)[] = [];
  /** Subscribes to one event of this document; anything malformed or about another document is ignored. */
  const on = <T extends { docId: string }>(event: string, schema: ZodType<T>, fn: (m: T) => void): (() => void) =>
    d.socket.on(event, (raw) => {
      const m = schema.safeParse(raw);
      if (m.success && m.data.docId === d.docId) fn(m.data);
    });

  return {
    engine,
    view: (): DocView => view,
    subscribe: (fn: () => void): (() => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start: async (): Promise<void> => {
      await engine.start();
      if (stopped) return;
      offs.push(
        d.socket.onConnect(join),
        d.socket.onDisconnect(() => {
          clearTimeout(rejoin);
          engine.disconnected();
          peers.clear();
          publishPeers();
          refresh();
        }),
        on(EVENTS.broadcast, broadcastSchema, (m) => {
          set({ epochSeen: Math.max(view.epochSeen, m.epoch) });
          engine.onBroadcast({ seq: m.seq, update: m.update });
        }),
        on(EVENTS.head, headSchema, (m) => engine.onHead(m.seq)),
        // access changed: joining again either brings the new role or the refusal that ends this session
        on(EVENTS.revoked, docEventSchema, () => {
          engine.disconnected();
          refresh();
          join();
        }),
        on(EVENTS.threads, docEventSchema, () => d.onThreads()),
        on(EVENTS.presence, presenceBroadcastSchema, (m) => {
          peers.set(m.peer.socketId, m.peer);
          publishPeers();
        }),
        on(EVENTS.left, leftSchema, (m) => {
          peers.delete(m.socketId);
          publishPeers();
        }),
      );
      set({ loaded: true });
      if (d.socket.connected()) join();
      refresh();
    },
    socketId: (): string | undefined => d.socket.id(),
    sendCursor: (cursor: { anchor: string; head: string } | null): void => d.socket.emit(EVENTS.presence, { docId: d.docId, cursor }),
    /** Leaves the document: what was typed last is still sent (for a moment), and everything local is on disk when the promise resolves. */
    stop: async (): Promise<void> => {
      stopped = true;
      clearTimeout(rejoin);
      offs.forEach((f) => f());
      engine.flush();
      await settledWithin(LINGER_MS, () => engine.saveState() !== 'unsaved' || !d.socket.connected(), (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      });
      engine.disconnected();
      engine.stop();
      d.socket.emit(EVENTS.leave, { docId: d.docId });
      await store.close();
    },
  };
};

export type DocSession = ReturnType<typeof createDocSession>;
