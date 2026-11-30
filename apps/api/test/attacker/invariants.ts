import type { Pool } from 'pg';
import * as Y from 'yjs';
import { resolveAnchor } from '@docs/shared/anchors/anchors';
import { FRAGMENT } from '@docs/shared/doc/schema';
import { hasSuggestion } from '@docs/shared/suggestions/decide';
import { waitFor } from '@docs/testkit/wait';
import { expect } from 'vitest';
import type { Peer } from './peer';

const jsonOf = (d: Y.Doc): unknown => d.getXmlFragment(FRAGMENT).toJSON();

const headOf = async (pool: Pool, docId: string): Promise<number> => (await pool.query<{ n: number | null }>('SELECT max(seq)::int AS n FROM doc_updates WHERE doc_id = $1', [docId])).rows[0]?.n ?? 0;

/**
 * The only convergence sync point: every peer is connected, has nothing waiting to be confirmed
 * and has received everything the server has committed.
 */
export const settle = async (pool: Pool, docId: string, peers: readonly Peer[], timeoutMs = 30_000): Promise<void> => {
  const state = async (): Promise<string> => {
    const head = await headOf(pool, docId);
    return JSON.stringify({ head, peers: peers.map((p) => ({ tab: p.tabId.slice(0, 6), save: p.engine.saveState(), outbox: p.engine.outbox().map((e) => e.state), lastSeq: p.engine.lastSeq(), url: p.connectedTo()?.slice(-5), trace: p.trace().slice(-6) })).filter((p) => p.save !== 'saved' || p.outbox.length > 0 || p.lastSeq < head) });
  };
  try {
    await waitFor(
      async () => {
        const head = await headOf(pool, docId);
        return peers.every((p) => p.engine.saveState() === 'saved' && p.engine.outbox().length === 0 && p.engine.lastSeq() >= head) || undefined;
      },
      { timeoutMs, intervalMs: 50, what: 'all peers to settle' },
    );
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : String(e)}; not settled: ${await state()}`);
  }
};

/** Recomputes everything from Postgres and compares it with what the peers believe (the skill's list). */
export const assertInvariants = async (pool: Pool, docId: string, peers: readonly Peer[]): Promise<void> => {
  const log = (await pool.query<{ seq: number; client_id: string; client_update_id: string; kind: string; lease_epoch: number; payload: Buffer }>('SELECT seq, client_id, client_update_id, kind, lease_epoch, payload FROM doc_updates WHERE doc_id = $1 ORDER BY seq', [docId])).rows;

  // Log: seqs are 1..n with no gaps, every client update id once.
  expect(log.map((r) => r.seq)).toEqual(log.map((_, i) => i + 1));
  const ids = log.filter((r) => r.kind === 'client').map((r) => `${r.client_id}:${r.client_update_id}`);
  expect(new Set(ids).size).toBe(ids.length);

  // Convergence: server replay = every peer.
  const replay = new Y.Doc({ gc: false });
  for (const r of log) Y.applyUpdate(replay, new Uint8Array(r.payload));
  for (const p of peers) expect(p.json(), `peer ${p.tabId.slice(0, 6)}`).toEqual(jsonOf(replay));

  // Durability: everything a peer saw acknowledged is in Postgres. An update that only repeats what the log
  // already holds (two people deleting the same character) is acknowledged without a row of its own, so the
  // check is that its content is part of the replayed history.
  const stored = new Set(log.map((r) => r.client_update_id));
  const replaySnapshot = Y.snapshot(replay);
  for (const p of peers) {
    for (const a of p.acked()) {
      expect(stored.has(a.id) || Y.snapshotContainsUpdate(replaySnapshot, a.update), `acked update ${a.id} is missing from Postgres`).toBe(true);
    }
  }

  // Fencing: no row carries an epoch other than the one that held the lease when it was written.
  const events = (await pool.query<{ epoch: number; start_seq: number }>('SELECT epoch, start_seq FROM lease_events WHERE doc_id = $1 ORDER BY epoch', [docId])).rows;
  for (const r of log) {
    const owner = [...events].reverse().find((e) => e.start_seq <= r.seq);
    expect(r.lease_epoch, `row ${r.seq} written under epoch ${r.lease_epoch}, lease history says ${owner?.epoch}`).toBe(owner?.epoch ?? r.lease_epoch);
  }

  // Suggestions: a decided one has left nothing behind in the text.
  const decided = await pool.query<{ id: string; state: string }>("SELECT id, state FROM suggestions WHERE doc_id = $1 AND state <> 'open'", [docId]);
  for (const sg of decided.rows) expect(hasSuggestion(replay.getXmlFragment(FRAGMENT), sg.id), `${sg.state} suggestion ${sg.id} still marks the text`).toBe(false);

  // Threads: open or resolved only while the anchored text exists, detached only when it does not.
  const threads = await pool.query<{ id: string; state: string; anchor_start: Buffer; anchor_end: Buffer }>('SELECT id, state, anchor_start, anchor_end FROM comment_threads WHERE doc_id = $1', [docId]);
  for (const t of threads.rows) {
    const alive = resolveAnchor(replay, { start: new Uint8Array(t.anchor_start), end: new Uint8Array(t.anchor_end) }) !== undefined;
    expect(alive, `thread ${t.id} is ${t.state}`).toBe(t.state !== 'detached');
  }

  // Nothing is left half-way.
  for (const p of peers) expect(p.outbox().filter((e) => e.state !== 'acked')).toEqual([]);
};
