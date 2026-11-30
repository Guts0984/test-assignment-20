import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendBlock, block, cloneDoc, mustCapture, newDoc, requireText } from '../doc/build';
import { indexLog, authorshipRuns, type LoggedUpdate } from '../authorship/authorship';
import { fragmentOf } from '../doc/build';
import { replaceFragment } from '../doc/replace';
import { restoreOverrides } from '../authorship/restore';
import { applyOverrides } from '../authorship/authorship';
import { plainText, readBlocks } from '../doc/model';
import { summarizeChanges } from './changes';

const text = (d: Y.Doc): string => readBlocks(fragmentOf(d)).map(plainText).join('|');

describe('version changes', () => {
  it('says who typed and who removed what between two versions', () => {
    const doc = newDoc(1);
    const first = mustCapture(doc, () => appendBlock(doc, block('a', 'hello world')));
    const base = cloneDoc(doc);
    doc.clientID = 2;
    const typed = mustCapture(doc, () => requireText(doc, 'a').insert(5, ' big'));
    doc.clientID = 3;
    const removed = mustCapture(doc, () => requireText(doc, 'a').delete(0, 6));
    expect(first.byteLength).toBeGreaterThan(0);
    const changes = summarizeChanges(base, [
      { seq: 2, authorId: 'ann', at: 10, update: typed },
      { seq: 3, authorId: 'bob', at: 20, update: removed },
    ]);
    expect(changes).toEqual([
      { seq: 2, authorId: 'ann', at: 10, inserted: ' big', deleted: '' },
      { seq: 3, authorId: 'bob', at: 20, inserted: '', deleted: 'hello ' },
    ]);
  });
});

describe('restoring a version', () => {
  it('replaces the content as a normal update and keeps the old authors', () => {
    const doc = newDoc(1);
    const log: LoggedUpdate[] = [];
    const by = (author: string, client: number, at: number, fn: () => void) => {
      doc.clientID = client;
      log.push({ authorId: author, at, update: mustCapture(doc, fn) });
    };
    by('ann', 1, 10, () => appendBlock(doc, block('a', 'Alpha')));
    by('bob', 2, 20, () => requireText(doc, 'a').insert(5, ' Beta'));
    const versionDoc = cloneDoc(doc);
    const versionRuns = authorshipRuns(fragmentOf(versionDoc), indexLog(log));
    by('cat', 3, 30, () => requireText(doc, 'a').delete(0, 5));
    expect(text(doc)).toBe(' Beta');

    const scratch = cloneDoc(doc);
    scratch.clientID = 9;
    const update = mustCapture(scratch, () => replaceFragment(fragmentOf(scratch), fragmentOf(versionDoc)));
    Y.applyUpdate(doc, update);
    expect(text(doc)).toBe('Alpha Beta');
    expect(readBlocks(fragmentOf(doc))).toEqual(readBlocks(fragmentOf(versionDoc))); // identical structure, block ids included

    const full = applyOverrides(indexLog([...log, { authorId: 'dee', at: 40, update }]), restoreOverrides(fragmentOf(scratch), versionRuns));
    const byAuthor = (a: string) => authorshipRuns(fragmentOf(doc), full).filter((r) => r.authorId === a).map((r) => r.text).join('');
    expect(byAuthor('ann')).toBe('Alpha');
    expect(byAuthor('bob')).toBe(' Beta');
    expect(byAuthor('dee')).toBe('');
  });
});
