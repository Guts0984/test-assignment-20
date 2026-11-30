import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, cloneDoc, fragmentOf, newDoc, requireText } from '../doc/build';
import { createOwnUndo } from './own-undo';

const t = (d: Y.Doc) => requireText(d, 'b1');

const peer = (seed: Y.Doc, id: number) => {
  const doc = cloneDoc(seed);
  doc.clientID = id;
  const origin = {};
  const undo = createOwnUndo(fragmentOf(doc), origin);
  const type = (pos: number, s: string) => doc.transact(() => t(doc).insert(pos, s), origin);
  return { doc, undo, type };
};

const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b), 'remote');
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'remote');
};

describe('own undo', () => {
  it('removes only your own interleaved characters, never the other person’s', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.boolean(), fc.nat(20)), { minLength: 1, maxLength: 14 }), (ops) => {
        const seed = newDoc(1);
        appendBlock(seed, block('b1', ''));
        const a = peer(seed, 2);
        const b = peer(seed, 3);
        const typed = { a: '', b: '' };
        ops.forEach(([isA, pos], i) => {
          const p = isA ? a : b;
          const ch = isA ? 'a' : 'b';
          typed[isA ? 'a' : 'b'] += ch;
          p.type(Math.min(pos, t(p.doc).length), ch);
          if (i % 2 === 0) sync(a.doc, b.doc);
        });
        sync(a.doc, b.doc);
        while (a.undo.canUndo()) a.undo.undo();
        sync(a.doc, b.doc);
        expect(t(a.doc).toString()).toBe('b'.repeat(typed.b.length));
        expect(t(b.doc).toString()).toBe(t(a.doc).toString());
        while (b.undo.canUndo()) b.undo.undo();
        sync(a.doc, b.doc);
        expect(t(a.doc).toString()).toBe('');
        expect(t(b.doc).toString()).toBe('');
      }),
      { numRuns: 80 },
    );
  });

  it('redo restores your own text without disturbing others', () => {
    const seed = newDoc(1);
    appendBlock(seed, block('b1', ''));
    const a = peer(seed, 2);
    const b = peer(seed, 3);
    a.type(0, 'mine');
    sync(a.doc, b.doc);
    b.type(2, 'THEIRS');
    sync(a.doc, b.doc);
    a.undo.undo();
    sync(a.doc, b.doc);
    expect(t(a.doc).toString()).toBe('THEIRS');
    a.undo.redo();
    sync(a.doc, b.doc);
    expect(t(b.doc).toString()).toBe('miTHEIRSne');
  });

  it('remote changes are not on the undo stack', () => {
    const seed = newDoc(1);
    appendBlock(seed, block('b1', ''));
    const a = peer(seed, 2);
    const b = peer(seed, 3);
    b.type(0, 'x');
    sync(a.doc, b.doc);
    expect(a.undo.canUndo()).toBe(false);
  });
});
