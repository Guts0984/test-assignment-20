import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, cloneDoc, mustCapture, fragmentOf, newDoc, requireText } from '../doc/build';
import { plainText, readBlocks } from '../doc/model';
import { clockRanges, fillerFor, makeFiller } from './filler';

const text = (d: Y.Doc): string => readBlocks(fragmentOf(d)).map(plainText).join('|');

const server = () => {
  const d = newDoc(1);
  appendBlock(d, block('a', 'alpha'));
  appendBlock(d, block('b', 'beta'));
  return d;
};

/** A client edits two blocks in separate updates, in order. */
const twoEdits = (base: Y.Doc) => {
  const client = cloneDoc(base);
  client.clientID = 77;
  const first = mustCapture(client, () => requireText(client, 'a').insert(5, ' FORBIDDEN'));
  const independent = mustCapture(client, () => requireText(client, 'b').insert(4, ' ok'));
  const dependent = mustCapture(client, () => requireText(client, 'a').insert(15, '!')); // typed right after the rejected text
  return { first, independent, dependent };
};

describe('rejection filler', () => {
  it('without it, every later update of that client is stuck behind the gap', () => {
    const base = server();
    const { first, independent } = twoEdits(base);
    expect(first.byteLength).toBeGreaterThan(0);
    const s = cloneDoc(base);
    Y.applyUpdate(s, independent); // first was rejected and never stored
    expect(text(s)).toBe('alpha|beta'); // the independent edit did not take effect
    expect((s as unknown as { store: { pendingStructs: unknown } }).store.pendingStructs).not.toBeNull();
  });

  it('with it, independent edits apply and edits anchored in the rejected text become nothing', () => {
    const base = server();
    const { first, independent, dependent } = twoEdits(base);
    const s = cloneDoc(base);
    Y.applyUpdate(s, fillerFor(first));
    Y.applyUpdate(s, independent);
    Y.applyUpdate(s, dependent);
    expect(text(s)).toBe('alpha|beta ok');
    expect((s as unknown as { store: { pendingStructs: unknown } }).store.pendingStructs).toBeNull();
  });

  it('a client that rebuilds from server state + filler + its remaining updates ends up identical to the server', () => {
    const base = server();
    const { first, independent, dependent } = twoEdits(base);
    const s = cloneDoc(base);
    for (const u of [fillerFor(first), independent, dependent]) Y.applyUpdate(s, u);
    const rebuilt = cloneDoc(base);
    rebuilt.clientID = 77;
    for (const u of [fillerFor(first), independent, dependent]) Y.applyUpdate(rebuilt, u);
    expect(Buffer.from(Y.encodeStateAsUpdate(rebuilt)).equals(Buffer.from(Y.encodeStateAsUpdate(s)))).toBe(true);
    expect(text(rebuilt)).toBe(text(s));
  });

  it('is idempotent and order-insensitive with later updates', () => {
    const base = server();
    const { first, independent } = twoEdits(base);
    const a = cloneDoc(base);
    for (const u of [fillerFor(first), independent, fillerFor(first)]) Y.applyUpdate(a, u);
    expect(text(a)).toBe('alpha|beta ok');
  });

  it('reports the clock ranges of an update, and a filler for no ranges is a valid empty update', () => {
    const base = server();
    const { first } = twoEdits(base);
    const r = clockRanges(first);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ client: 77, from: 0 });
    expect(() => Y.applyUpdate(newDoc(), makeFiller([]))).not.toThrow();
  });
});
