import * as Y from 'yjs';
import type { Role } from '../../access/roles';
import { newDoc } from '../../doc/build';
import { fillerFor } from '../../validation/filler';
import { validateUpdate } from '../../validation/validate-update';
import type { CatchUp, JoinResult, SendResult, Store, Persisted, Timers, Transport } from '../types';

type Member = { readonly userId: string; role: Role; readonly clientIds: Set<number>; readonly onBroadcast: (m: { seq: number; update: Uint8Array }) => void };

/** An in-memory stand-in for the real server: same validator, same placeholders, same sequence numbers. */
export const createFakeServer = () => {
  const doc = newDoc();
  const log: { seq: number; update: Uint8Array; clientUpdateId: string }[] = [];
  const members = new Map<string, Member>();
  const seen = new Map<string, number>();
  const protections = new Map<string, Set<string>>();
  let nextClientId = 100;
  let banned = false;
  let revoked = false;

  const commit = (update: Uint8Array, clientUpdateId: string): number => {
    const seq = log.length + 1;
    log.push({ seq, update, clientUpdateId });
    Y.applyUpdate(doc, update);
    for (const m of members.values()) m.onBroadcast({ seq, update });
    return seq;
  };

  const transportFor = (userId: string, onBroadcast: Member['onBroadcast'], reachable: () => boolean): Transport => {
    const join = async (lastSeq: number, known: number | undefined): Promise<JoinResult> => {
      if (!reachable()) throw new Error('offline');
      const m = members.get(userId) ?? { userId, role: 'editor' as Role, clientIds: new Set<number>(), onBroadcast };
      const id = known !== undefined && m.clientIds.has(known) ? known : nextClientId++;
      m.clientIds.add(id);
      members.set(userId, { ...m, onBroadcast });
      const tail = log.filter((l) => l.seq > lastSeq);
      return { ok: true, yjsClientId: id, role: m.role, directEditBanned: banned, headSeq: log.length, updates: tail };
    };
    const send = async (e: { clientUpdateId: string; update: Uint8Array; abandoned: boolean }): Promise<SendResult> => {
      if (!reachable()) throw new Error('offline');
      const known = seen.get(e.clientUpdateId);
      if (known !== undefined) return { status: 'acked', seq: known, duplicate: true };
      const m = members.get(userId);
      if (!m) throw new Error('not joined');
      if (revoked) return { status: 'rejected', code: 'ACCESS_REVOKED', message: 'no access', placeholder: false };
      if (e.abandoned) {
        commit(fillerFor(e.update), e.clientUpdateId);
        return { status: 'rejected', code: 'UPDATE_TOO_LARGE', message: 'too large', placeholder: true };
      }
      const v = validateUpdate({
        base: doc, update: e.update, sender: { userId, role: m.role, allowedClientIds: m.clientIds }, directEditBanned: banned, protections,
        maxUpdateBytes: 1_000_000, maxStructs: 100_000,
      });
      if (!v.ok) {
        if (v.error.code === 'MISSING_DEPS') return { status: 'retry', code: 'MISSING_DEPS', retryAfterMs: 10 };
        commit(fillerFor(e.update), e.clientUpdateId);
        return { status: 'rejected', code: v.error.code, message: v.error.message, placeholder: true };
      }
      if (Y.snapshotContainsUpdate(Y.snapshot(doc), e.update)) return { status: 'acked', seq: log.length, duplicate: true };
      const seq = commit(e.update, e.clientUpdateId);
      seen.set(e.clientUpdateId, seq);
      return { status: 'acked', seq, duplicate: false };
    };
    const catchUp = async (from: number): Promise<CatchUp> => {
      if (!reachable()) throw new Error('offline');
      return { ok: true, updates: log.filter((l) => l.seq > from), headSeq: log.length };
    };
    return { join, send, catchUp };
  };

  return {
    doc,
    log,
    transportFor,
    setRole: (userId: string, role: Role): void => {
      const m = members.get(userId);
      if (m) m.role = role;
    },
    protect: (sid: string, allowed: string[] = []): void => void protections.set(sid, new Set(allowed)),
    /** Nobody may write (the page is in the trash): refused without a placeholder. */
    setRevoked: (v: boolean): void => {
      revoked = v;
    },
    setBanned: (v: boolean): void => {
      banned = v;
    },
    /** Applies an update made by the page owner directly (e.g. protecting a section). */
    ownerEdit: (update: Uint8Array): number => commit(update, `owner-${log.length}`),
  };
};

export const memoryStore = (): Store & { readonly snapshot: () => Persisted | undefined } => {
  let p: Persisted | undefined;
  return {
    load: async () => p ?? { baseState: undefined, outbox: [], rejected: [], lastSeq: 0, yjsClientId: undefined },
    save: async (next) => {
      p = next;
    },
    snapshot: () => p,
  };
};

/** Timers that run only when the test says so: no real waiting. */
export const manualTimers = () => {
  let now = 0;
  const queue: { at: number; fn: () => void; live: boolean }[] = [];
  const timers: Timers = {
    now: () => now,
    after: (fn, ms) => {
      const t = { at: now + ms, fn, live: true };
      queue.push(t);
      return () => {
        t.live = false;
      };
    },
  };
  return {
    timers,
    advance: async (ms: number): Promise<void> => {
      const end = now + ms;
      for (;;) {
        const due = queue.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        due.live = false;
        now = Math.max(now, due.at);
        due.fn();
        await new Promise((r) => setImmediate(r));
      }
      now = end;
    },
  };
};
