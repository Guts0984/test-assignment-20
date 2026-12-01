import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { newDoc } from './build';

const REMOTE = 'remote';

/** Two people bold the same words at once; then each copy receives the other's change. */
const concurrentBold = () => {
  const seed = newDoc(1);
  seed.getText('t').insert(0, 'hello world');
  const start = Y.encodeStateAsUpdate(seed);
  const [a, b] = [newDoc(2), newDoc(3)];
  for (const d of [a, b]) Y.applyUpdate(d, start, REMOTE);
  a.getText('t').format(0, 5, { bold: true });
  b.getText('t').format(0, 5, { bold: true });
  b.getText('t').format(2, 5, { italic: true });
  return { start, a, b, fromA: Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)), fromB: Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)) };
};

describe('newDoc', () => {
  it('never changes itself when it receives formatting: no local update follows a remote one', () => {
    const { a, b, fromA, fromB } = concurrentBold();
    const local: Uint8Array[] = [];
    for (const d of [a, b]) d.on('update', (u: Uint8Array, origin: unknown) => origin !== REMOTE && local.push(u));
    Y.applyUpdate(a, fromB, REMOTE);
    Y.applyUpdate(b, fromA, REMOTE);
    expect(local).toEqual([]);
  });

  it('is the sum of its updates: copies that received them in different orders and batches are identical', () => {
    const { start, a, b, fromA, fromB } = concurrentBold();
    Y.applyUpdate(a, fromB, REMOTE);
    Y.applyUpdate(b, fromA, REMOTE);
    const replay = newDoc(9);
    for (const u of [start, fromB, fromA]) Y.applyUpdate(replay, u, REMOTE);
    const merged = newDoc(8);
    Y.applyUpdate(merged, Y.mergeUpdates([fromA, start, fromB]), REMOTE);
    const state = (d: Y.Doc) => Buffer.from(Y.encodeStateAsUpdate(d)).toString('hex');
    const delta = (d: Y.Doc) => JSON.stringify(d.getText('t').toDelta());
    expect(new Set([a, b, replay, merged].map(delta)).size).toBe(1);
    expect(new Set([a, b, replay, merged].map((d) => Y.encodeStateVector(d).toString())).size).toBe(1);
    expect(new Set([a, b, replay, merged].map((d) => Buffer.from(Y.encodeSnapshot(Y.snapshot(d))).toString('hex'))).size).toBe(1);
    expect(state(a).length).toBeGreaterThan(0);
  });
});
