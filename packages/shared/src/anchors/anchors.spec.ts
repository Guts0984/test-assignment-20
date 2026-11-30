import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, cloneDoc, fragmentOf, newDoc, requireText } from '../doc/build';
import { anchorAt, anchoredText, createAnchor, locate, resolveAnchor, type Anchor } from './anchors';

const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error('expected a value');
  return v;
};

const setup = (): { doc: Y.Doc; anchor: Anchor } => {
  const doc = newDoc(1);
  appendBlock(doc, block('b1', 'the quick brown fox'));
  const a = createAnchor(requireText(doc, 'b1'), 4, 15);
  if (!a.ok) throw new Error('anchor');
  return { doc, anchor: a.value };
};
const text = (d: Y.Doc) => requireText(d, 'b1');

describe('comment anchors', () => {
  it('points at the selected text', () => {
    const { doc, anchor } = setup();
    expect(anchoredText(doc, anchor)).toBe('quick brown');
  });

  it('moves with edits before, after and inside the fragment', () => {
    const { doc, anchor } = setup();
    text(doc).insert(0, 'PREFIX ');
    text(doc).insert(text(doc).length, ' SUFFIX');
    const r = must(resolveAnchor(doc, anchor));
    text(doc).insert(r.from + 5, ',');
    expect(anchoredText(doc, anchor)).toBe('quick, brown');
  });

  it('does not swallow text typed right at its edges', () => {
    const { doc, anchor } = setup();
    const r = must(resolveAnchor(doc, anchor));
    text(doc).insert(r.to, '!!');
    text(doc).insert(r.from, '??');
    expect(anchoredText(doc, anchor)).toBe('quick brown');
  });

  it('shrinks when part is deleted and disappears only when the whole fragment is', () => {
    const { doc, anchor } = setup();
    text(doc).delete(4, 6);
    expect(anchoredText(doc, anchor)).toBe('brown');
    const r = must(resolveAnchor(doc, anchor));
    text(doc).delete(r.from, r.to - r.from);
    expect(anchoredText(doc, anchor)).toBeUndefined();
  });

  it('is gone when the whole block is deleted', () => {
    const { doc, anchor } = setup();
    fragmentOf(doc).delete(0, 1);
    expect(resolveAnchor(doc, anchor)).toBeUndefined();
  });

  it('rejects empty and out-of-range selections', () => {
    const { doc } = setup();
    expect(createAnchor(text(doc), 3, 3).ok).toBe(false);
    expect(createAnchor(text(doc), 3, 900).ok).toBe(false);
    expect(createAnchor(text(doc), 5, 3).ok).toBe(false);
  });

  it('never throws on garbage anchor bytes', () => {
    const { doc } = setup();
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), fc.uint8Array({ maxLength: 40 }), (s, e) => {
        expect(() => resolveAnchor(doc, { start: s, end: e })).not.toThrow();
      }),
    );
  });

  it('resolves identically on every replica after concurrent edits (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(25), fc.string({ minLength: 1, maxLength: 4 })), { maxLength: 8 }),
        (ops) => {
          const { doc, anchor } = setup();
          const other = cloneDoc(doc);
          other.clientID = 2;
          for (const [pos, s] of ops) text(other).insert(Math.min(pos, text(other).length), s);
          text(doc).insert(0, 'z');
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
          Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
          expect(anchoredText(doc, anchor)).toBe(anchoredText(other, anchor));
        },
      ),
    );
  });

  it('can be re-created at a recorded location (restore re-attaching)', () => {
    const { doc, anchor } = setup();
    const loc = must(locate(doc, fragmentOf(doc), anchor));
    const again = must(anchorAt(fragmentOf(doc), loc));
    expect(anchoredText(doc, again)).toBe('quick brown');
  });
});
