import type * as Y from 'yjs';
import type { Pool } from 'pg';
import { fromPg } from '@docs/db/queryable';
import { loadDocState } from '@docs/db/sql/doc-state';
import { acquireLease, readLease, releaseLease, renewLease } from '@docs/db/sql/lease';
import type { Clock } from '../../../common/clock';

/** A document this copy currently owns: the live Yjs state plus the lease epoch it may write under. */
export type Host = {
  readonly docId: string;
  readonly epoch: number;
  readonly doc: Y.Doc;
  headSeq: number;
  /** Clock time of the last successful acquire or renewal. */
  renewedAt: number;
  lastActivity: number;
  draining: boolean;
  dropped: boolean;
  /** Serialises everything that writes this document. */
  chain: Promise<unknown>;
};

export type Located =
  | { readonly kind: 'local'; readonly host: Host }
  | { readonly kind: 'remote'; readonly holder: string; readonly addr: string; readonly epoch: number }
  | { readonly kind: 'unavailable' };

export type HostManagerDeps = {
  readonly pool: Pool;
  readonly clock: Clock;
  /** Unique per process start, so a restarted copy never mistakes an old lease for its own. */
  readonly me: string;
  /** Where other copies reach this one; known only after the internal port is listening. */
  readonly addr: () => string;
  readonly ttlMs: number;
  readonly renewMs: number;
  readonly idleReleaseMs: number;
  readonly hasSubscribers: (docId: string) => boolean;
  readonly onDropped?: (docId: string, reason: string) => void;
};

const PG_FK_VIOLATION = '23503';

export const createHostManager = (d: HostManagerDeps) => {
  const q = fromPg(d.pool);
  const hosts = new Map<string, Host>();
  const acquiring = new Map<string, Promise<Located>>();
  let timer: NodeJS.Timeout | undefined;

  const nowMs = (): number => d.clock.now().getTime();

  /** A host may take writes only while its lease is certainly still ours: stop one renewal early. */
  const valid = (h: Host): boolean => !h.dropped && !h.draining && nowMs() - h.renewedAt < d.ttlMs - d.renewMs;

  const drop = (h: Host, reason: string): void => {
    if (h.dropped) return;
    h.dropped = true;
    if (hosts.get(h.docId) === h) hosts.delete(h.docId);
    d.onDropped?.(h.docId, reason);
  };

  const becomeHost = async (docId: string, epoch: number): Promise<Host> => {
    const { doc, headSeq } = await loadDocState(q, docId);
    const now = nowMs();
    const host: Host = { docId, epoch, doc, headSeq, renewedAt: now, lastActivity: now, draining: false, dropped: false, chain: Promise.resolve() };
    hosts.set(docId, host);
    return host;
  };

  const locate = async (docId: string): Promise<Located> => {
    const local = hosts.get(docId);
    if (local && valid(local)) return { kind: 'local', host: local };
    if (local) drop(local, 'lease no longer certain');

    const lease = await readLease(q, docId);
    const now = d.clock.now();
    if (lease?.holder && lease.expiresAt.getTime() >= now.getTime()) {
      if (lease.holder !== d.me) return { kind: 'remote', holder: lease.holder, addr: lease.holderAddr ?? '', epoch: lease.epoch };
      // The lease names this process but there is no usable host: give it up so it can be re-acquired cleanly.
      await releaseLease(q, { docId, me: d.me, epoch: lease.epoch, now, graceMs: 0 });
    }
    try {
      const epoch = await acquireLease(d.pool, { docId, me: d.me, addr: d.addr(), now, ttlMs: d.ttlMs, reason: lease?.holder ? 'takeover' : 'acquire' });
      if (epoch === undefined) {
        const after = await readLease(q, docId);
        return after?.holder && after.holder !== d.me ? { kind: 'remote', holder: after.holder, addr: after.holderAddr ?? '', epoch: after.epoch } : { kind: 'unavailable' };
      }
      return { kind: 'local', host: await becomeHost(docId, epoch) };
    } catch (e) {
      if ((e as { code?: unknown }).code === PG_FK_VIOLATION) return { kind: 'unavailable' };
      throw e;
    }
  };

  /** Finds the owner of a document, taking over if the lease is free or expired. Concurrent callers share one attempt. */
  const acquireOrLocate = (docId: string): Promise<Located> => {
    const inFlight = acquiring.get(docId);
    if (inFlight) return inFlight;
    const p = locate(docId).finally(() => acquiring.delete(docId));
    acquiring.set(docId, p);
    return p;
  };

  /** Runs `fn` after everything queued before it on this document has finished. */
  const run = <T>(h: Host, fn: () => Promise<T>): Promise<T> => {
    const next = h.chain.then(fn, fn);
    h.chain = next.catch(() => undefined);
    return next;
  };

  const renewAll = async (): Promise<void> => {
    await Promise.all(
      [...hosts.values()].map(async (h) => {
        const now = d.clock.now();
        try {
          const r = await renewLease(q, { docId: h.docId, me: d.me, epoch: h.epoch, now, ttlMs: d.ttlMs });
          if (!r) return drop(h, 'lease taken over');
          h.renewedAt = now.getTime();
          if (r.handoffTo && r.handoffTo !== d.me) {
            h.draining = true;
            await h.chain; // let queued writes finish, then hand over
            await releaseLease(q, { docId: h.docId, me: d.me, epoch: h.epoch, now: d.clock.now(), graceMs: d.ttlMs });
            return drop(h, 'handed off');
          }
          if (!d.hasSubscribers(h.docId) && nowMs() - h.lastActivity > d.idleReleaseMs) {
            h.draining = true;
            await h.chain;
            await releaseLease(q, { docId: h.docId, me: d.me, epoch: h.epoch, now: d.clock.now(), graceMs: 0 });
            return drop(h, 'idle');
          }
        } catch {
          // the database is unreachable: renewedAt stops advancing, so this host stops accepting writes by itself
        }
      }),
    );
  };

  return {
    acquireOrLocate,
    run,
    valid,
    drop,
    get: (docId: string): Host | undefined => hosts.get(docId),
    list: (): readonly Host[] => [...hosts.values()],
    /** Drops every hosted document without touching the database (used when this process was frozen). */
    fenceAll: (reason: string): void => [...hosts.values()].forEach((h) => drop(h, reason)),
    start: (): void => {
      timer = setInterval(() => void renewAll(), d.renewMs);
      timer.unref();
    },
    stop: (): void => {
      if (timer) clearInterval(timer);
    },
    renewAll,
  };
};

export type HostManager = ReturnType<typeof createHostManager>;
