import * as Y from 'yjs';
import { newDoc } from '../doc/build';
import { clockRanges, placeholderOf } from '../validation/filler';
import type { OutboxEntry, Persisted, SaveState, Store, Timers, Transport } from './types';

export type EngineDeps = {
  readonly transport: Transport;
  readonly store: Store;
  readonly timers: Timers;
  readonly newId: () => string;
  /** Local edits within this window are merged into one update before they are sent. */
  readonly batchMs: number;
  readonly retryMs: number;
  /** An edit larger than this is never sent: the server is only told to skip it. */
  readonly maxUpdateBytes: number;
};

const REMOTE = 'sync-remote';
const RESTORE = 'sync-restore';

export type EngineEvents = {
  /** The local document object was replaced (after a rejection); the editor must rebind to it. */
  readonly onReplaced: (doc: Y.Doc) => void;
  readonly onChange: () => void;
  /** This tab needs a new author id: join again (the engine is told the result through `connected()`). */
  readonly onNeedsJoin: () => void;
};

/**
 * The client side of the sync protocol. Local edits are written to the outbox before they are sent
 * and are resent with the same id until the server confirms them, so nothing is lost or doubled.
 * "Saved" is derived only from server acknowledgements. A rejected update is rolled back by
 * rebuilding the document from the server-confirmed state plus the edits that are still waiting.
 */
export const createSyncEngine = (d: EngineDeps, events: EngineEvents) => {
  const base = newDoc(); // exactly what the server has confirmed
  let doc = newDoc(); // base + edits not yet confirmed
  let outbox: OutboxEntry[] = [];
  let rejected: OutboxEntry[] = [];
  let lastSeq = 0;
  let yjsClientId: number | undefined;
  let connected = false;
  let inFlight = false;
  let started = false;
  let batch: Uint8Array[] = [];
  let cancelBatch: (() => void) | undefined;
  let cancelRetry: (() => void) | undefined;
  let cancelHint: (() => void) | undefined;
  const ahead = new Map<number, Uint8Array>();

  const persist = async (): Promise<void> => {
    const p: Persisted = { baseState: Y.encodeStateAsUpdate(base), outbox, rejected, lastSeq, yjsClientId };
    await d.store.save(p);
  };

  /**
   * Yjs replaces a document's client id by a random one whenever a non-local update advances it (rebuilding from our own
   * unsent edits does). Edits under an id the server did not assign are refused, so ours is put back every time.
   */
  const apply = (target: Y.Doc, update: Uint8Array, origin: string): void => {
    Y.applyUpdate(target, update, origin);
    if (target === doc && yjsClientId !== undefined && target.clientID !== yjsClientId) target.clientID = yjsClientId;
  };

  const attach = (target: Y.Doc): void => {
    target.on('update', (update: Uint8Array, origin: unknown) => {
      if (target !== doc || origin === REMOTE || origin === RESTORE) return;
      batch.push(update);
      cancelBatch ??= d.timers.after(flushBatch, d.batchMs);
    });
  };

  const flushBatch = (): void => {
    cancelBatch = undefined;
    if (batch.length === 0) return;
    const update = batch.length === 1 ? (batch[0] as Uint8Array) : Y.mergeUpdates(batch);
    batch = [];
    outbox = [...outbox, { clientUpdateId: d.newId(), update, state: 'pending', createdAt: d.timers.now() }];
    void persist().then(() => {
      events.onChange();
      pump();
    });
  };

  const setEntry = (id: string, patch: Partial<OutboxEntry>): void => {
    outbox = outbox.map((e) => (e.clientUpdateId === id ? { ...e, ...patch } : e));
  };

  /** Rebuilds the local document from confirmed state + the edits still waiting, dropping what the server refused. */
  const rebuild = (): void => {
    const next = newDoc();
    doc = next;
    apply(next, Y.encodeStateAsUpdate(base), RESTORE);
    for (const e of outbox) apply(next, e.update, RESTORE);
    if (yjsClientId !== undefined) next.clientID = yjsClientId;
    attach(next);
    events.onReplaced(next);
  };

  const refuse = (e: OutboxEntry, code: string, message: string): void => {
    outbox = outbox.filter((o) => o.clientUpdateId !== e.clientUpdateId);
    rejected = [...rejected, { ...e, state: 'rejected', code, message }];
  };

  const onRejected = (entry: OutboxEntry, code: string, message: string, placeholder: boolean): void => {
    // whatever was typed and not yet written to the outbox belongs to the document that is about to be replaced
    cancelBatch?.();
    flushBatch();
    refuse(entry, code, message);
    if (placeholder) {
      // The server closed the gap with an empty placeholder; apply the same one so later edits integrate here too.
      Y.applyUpdate(base, placeholderOf(entry.update, d.maxUpdateBytes), REMOTE);
    } else {
      // The refused clocks stay open on the server, so nothing more can follow under this author id: the edits that
      // already do are refused with it, and this tab continues under a new id.
      const gone = new Set(clockRanges(entry.update).map((r) => r.client));
      for (const e of outbox) {
        if (clockRanges(e.update).some((r) => gone.has(r.client))) refuse(e, 'DEPENDS_ON_REJECTED', 'It continued an edit that was not accepted');
      }
      yjsClientId = undefined;
      events.onNeedsJoin();
    }
    rebuild();
  };

  const pump = (): void => {
    if (!connected || inFlight) return;
    const next = outbox.find((e) => e.state === 'pending');
    if (!next) return;
    inFlight = true;
    let failed = false;
    setEntry(next.clientUpdateId, { state: 'sent' });
    const abandoned = next.update.byteLength > d.maxUpdateBytes;
    void d.transport
      .send({ clientUpdateId: next.clientUpdateId, update: abandoned ? placeholderOf(next.update, d.maxUpdateBytes) : next.update, abandoned })
      .then(
        async (res) => {
          if (res.status === 'acked') {
            Y.applyUpdate(base, next.update, REMOTE);
            outbox = outbox.filter((e) => e.clientUpdateId !== next.clientUpdateId);
          } else if (res.status === 'rejected') {
            onRejected(next, res.code, res.message, res.placeholder);
          } else {
            setEntry(next.clientUpdateId, { state: 'pending' });
            cancelRetry?.();
            cancelRetry = d.timers.after(pump, Math.max(res.retryAfterMs, 20));
          }
          await persist();
        },
        () => {
          // No answer: resend with the same id, but only after a pause, so a broken connection never turns into a retry storm.
          failed = true;
          setEntry(next.clientUpdateId, { state: 'pending' });
          cancelRetry?.();
          cancelRetry = d.timers.after(pump, d.retryMs);
        },
      )
      .finally(() => {
        inFlight = false;
        events.onChange();
        if (!failed) pump();
      });
  };

  const applyRemote = (update: Uint8Array): void => {
    Y.applyUpdate(base, update, REMOTE);
    apply(doc, update, REMOTE);
  };

  const drain = (): void => {
    for (let next = ahead.get(lastSeq + 1); next; next = ahead.get(lastSeq + 1)) {
      ahead.delete(lastSeq + 1);
      applyRemote(next);
      lastSeq += 1;
    }
  };

  const catchUp = async (): Promise<void> => {
    const r = await d.transport.catchUp(lastSeq);
    if (!r.ok) return;
    if (r.state) {
      applyRemote(r.state);
      lastSeq = Math.max(lastSeq, r.headSeq);
      for (const k of [...ahead.keys()]) if (k <= lastSeq) ahead.delete(k);
    }
    for (const u of r.updates) if (u.seq > lastSeq) ahead.set(u.seq, u.update);
    drain();
    await persist();
    events.onChange();
  };

  /** For fire-and-forget triggers: a dropped connection mid-request is routine and is repaired by the next hint or reconnect. */
  const tryCatchUp = (): void => {
    void catchUp().catch(() => undefined);
  };

  return {
    /** Loads what a previous session left behind. Call once before the first `connected()`. */
    start: async (): Promise<Y.Doc> => {
      const p = await d.store.load();
      if (p.baseState) Y.applyUpdate(base, p.baseState, RESTORE);
      outbox = p.outbox.map((e) => ({ ...e, state: 'pending' as const }));
      rejected = [...p.rejected];
      lastSeq = p.lastSeq;
      yjsClientId = p.yjsClientId;
      rebuild();
      started = true;
      return doc;
    },
    getDoc: (): Y.Doc => doc,

    /** The socket is up: join, catch up, then resend everything unconfirmed. */
    connected: async (): Promise<{ ok: true } | { ok: false; code: string }> => {
      if (!started) throw new Error('call start() first');
      const j = await d.transport.join(lastSeq, yjsClientId);
      if (!j.ok) return j;
      yjsClientId = j.yjsClientId;
      doc.clientID = j.yjsClientId;
      if (j.state) {
        applyRemote(j.state);
        lastSeq = Math.max(lastSeq, j.headSeq);
        for (const k of [...ahead.keys()]) if (k <= lastSeq) ahead.delete(k);
      }
      for (const u of j.updates) if (u.seq > lastSeq) ahead.set(u.seq, u.update);
      drain();
      connected = true;
      await persist();
      events.onChange();
      pump();
      return { ok: true };
    },

    disconnected: (): void => {
      connected = false;
      inFlight = false;
      outbox = outbox.map((e) => (e.state === 'sent' ? { ...e, state: 'pending' as const } : e));
      events.onChange();
    },

    /** A committed update from the server (including our own, echoed back). */
    onBroadcast: (m: { seq: number; update: Uint8Array }): void => {
      if (m.seq <= lastSeq) return;
      ahead.set(m.seq, m.update);
      drain();
      if (ahead.size > 0) tryCatchUp(); // a hole: ask for what was missed
      events.onChange();
    },

    /** The server says how far the document has been committed; fetch if we are behind and nothing arrives. */
    onHead: (seq: number): void => {
      if (seq <= lastSeq) return;
      cancelHint?.();
      cancelHint = d.timers.after(tryCatchUp, 150);
    },

    catchUp,
    flush: (): void => {
      cancelBatch?.();
      flushBatch();
    },

    saveState: (): SaveState => (!connected ? 'offline' : outbox.length > 0 || batch.length > 0 ? 'unsaved' : 'saved'),
    outbox: (): readonly OutboxEntry[] => outbox,
    rejected: (): readonly OutboxEntry[] => rejected,
    /** The person has read the notice. */
    dismissRejected: (): void => {
      rejected = [];
      void persist();
      events.onChange();
    },
    lastSeq: (): number => lastSeq,
    clientId: (): number | undefined => yjsClientId,
    stop: (): void => {
      cancelBatch?.();
      cancelRetry?.();
      cancelHint?.();
    },
  };
};

export type SyncEngine = ReturnType<typeof createSyncEngine>;
