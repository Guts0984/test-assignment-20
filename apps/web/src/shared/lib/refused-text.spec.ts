import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { insertedText } from './refused-text';

describe('insertedText', () => {
  it('reads the inserted words back, and nothing from a deletion', () => {
    const doc = new Y.Doc({ gc: false });
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    doc.getText('t').insert(0, '<b>hello</b> мир');
    doc.getText('t').delete(0, 3);
    expect(updates.map(insertedText)).toEqual(['<b>hello</b> мир', '']);
  });

  it('survives bytes that are not an update', () => {
    expect(insertedText(new Uint8Array([9, 9, 9, 9]))).toBe('');
  });
});
