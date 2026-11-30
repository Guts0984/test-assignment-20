import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { applyOverrides, authorshipRuns, indexUpdate, emptyIndex, type AuthorshipIndex } from '../authorship/authorship';
import { appendBlock, block, captureUpdate, cloneDoc, element, fragmentOf, mustCapture, newDoc, requireText, textNode, topBlocks } from '../doc/build';
import { plainText, readBlocks } from '../doc/model';
import { MARK_DELETE, MARK_INSERT } from '../doc/schema';
import { applyDecision, hasSuggestion, type Decision } from './decide';

const ins = (sid: string, author: string) => ({ [MARK_INSERT]: { sid, author } });
const del = (sid: string, author: string) => ({ [MARK_DELETE]: { sid, author } });

const t = (d: Y.Doc) => requireText(d, 'b1');
const content = (d: Y.Doc) => readBlocks(fragmentOf(d)).map(plainText).join('|');

/** alice's suggestion: delete "old " and insert "NEW ", then bob edits inside her insertion. */
const scenario = () => {
  const doc = newDoc(1);
  let index: AuthorshipIndex = emptyIndex;
  const log = (author: string, fn: () => void) => {
    const u = mustCapture(doc, fn);
    index = indexUpdate(index, { authorId: author, at: 1, update: u });
  };
  doc.clientID = 1;
  log('base', () => appendBlock(doc, block('b1', 'old text here')));
  doc.clientID = 2;
  log('alice', () => {
    t(doc).format(0, 4, del('s', 'alice'));
    t(doc).insert(0, 'NEW ', ins('s', 'alice'));
  });
  doc.clientID = 3;
  log('bob', () => t(doc).insert(2, 'ZZ', ins('s', 'alice')));
  return { doc, index: () => index };
};

const decide = (doc: Y.Doc, decision: Decision) => {
  let ranges: ReturnType<typeof applyDecision> = [];
  captureUpdate(doc, () => {
    ranges = applyDecision(fragmentOf(doc), 's', decision);
  });
  return ranges;
};

describe('suggestion decisions', () => {
  it('accept turns the whole suggestion, including edits to it, into plain text', () => {
    const { doc } = scenario();
    decide(doc, 'accept');
    expect(content(doc)).toBe('NEZZW text here');
    expect(hasSuggestion(fragmentOf(doc), 's')).toBe(false);
  });

  it('reject removes the insertion with all edits to it and keeps the deleted text', () => {
    const { doc } = scenario();
    decide(doc, 'reject');
    expect(content(doc)).toBe('old text here');
    expect(hasSuggestion(fragmentOf(doc), 's')).toBe(false);
  });

  it('accepted text is attributed to the suggestion author, even the part someone else typed', () => {
    const { doc, index } = scenario();
    const ranges = decide(doc, 'accept');
    const withOverride = applyOverrides(
      index(),
      ranges.map((r) => ({ ...r, authorId: 'alice', at: 5 })),
    );
    const runs = authorshipRuns(fragmentOf(doc), withOverride);
    const byAuthor = (a: string) => runs.filter((r) => r.authorId === a).map((r) => r.text).join('');
    expect(byAuthor('alice')).toBe('NEZZW ');
    expect(byAuthor('bob')).toBe('');
    expect(byAuthor('base')).toBe('text here');
  });

  it('is idempotent: deciding again changes nothing', () => {
    const { doc } = scenario();
    decide(doc, 'accept');
    expect(captureUpdate(doc, () => void applyDecision(fragmentOf(doc), 's', 'accept'))).toBeUndefined();
  });

  it('removes or keeps suggested blocks', () => {
    const mk = () => {
      const doc = newDoc(1);
      appendBlock(doc, block('b1', 'x'));
      appendBlock(doc, element('paragraph', { bid: 'n', sg: 's', sga: 'alice' }, [textNode('suggested block')]));
      return doc;
    };
    const a = mk();
    decide(a, 'accept');
    expect(topBlocks(a)).toHaveLength(2);
    expect(hasSuggestion(fragmentOf(a), 's')).toBe(false);
    const r = mk();
    decide(r, 'reject');
    expect(topBlocks(r)).toHaveLength(1);
  });

  it('converges when an edit to the suggestion races the decision (both orders)', () => {
    fc.assert(
      fc.property(fc.constantFrom<Decision>('accept', 'reject'), fc.nat(4), fc.string({ minLength: 1, maxLength: 3 }), (d, pos, s) => {
        const { doc } = scenario();
        const editor = cloneDoc(doc);
        editor.clientID = 9;
        const edit = mustCapture(editor, () => t(editor).insert(pos, s, ins('s', 'alice')));
        const server = cloneDoc(doc);
        server.clientID = 8;
        const decision = mustCapture(server, () => void applyDecision(fragmentOf(server), 's', d));
        Y.applyUpdate(server, edit);
        const fix = captureUpdate(server, () => void applyDecision(fragmentOf(server), 's', d));
        // Every replica that gets edit + decision + enforcement ends identical and mark free.
        const peer = cloneDoc(doc);
        for (const u of [decision, edit, ...(fix ? [fix] : [])]) Y.applyUpdate(peer, u);
        const peer2 = cloneDoc(doc);
        for (const u of [...(fix ? [fix] : []), edit, decision]) Y.applyUpdate(peer2, u);
        expect(content(peer)).toBe(content(server));
        expect(content(peer2)).toBe(content(server));
        expect(hasSuggestion(fragmentOf(server), 's')).toBe(false);
      }),
      { numRuns: 60 },
    );
  });
});
