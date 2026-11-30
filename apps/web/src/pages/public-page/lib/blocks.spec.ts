import { describe, expect, it } from 'vitest';
import { appendBlock, block, fragmentOf, newDoc, requireText } from '@docs/shared/doc/build';
import { readBlocks } from '@docs/shared/doc/model';
import { hrefOf, isProposed, readPublicBlocks, visibleRuns } from './blocks';

describe('public page content', () => {
  it('reads what the server really sends for a document, with its text', () => {
    const doc = newDoc();
    appendBlock(doc, block('a', 'hello'));
    requireText(doc, 'a').insert(5, ' proposed', { suggestionInsert: { sid: 's', author: 'u' } });
    const blocks = readPublicBlocks(JSON.parse(JSON.stringify(readBlocks(fragmentOf(doc)))) as unknown[]);
    const text = blocks.flatMap((b) => (b.kind === 'element' ? b.children : [])).flatMap((c) => (c.kind === 'text' ? visibleRuns(c.runs) : []));
    expect(text.map((r) => r.text)).toEqual(['hello']);
  });

  it('keeps text proposed for deletion and hides proposed blocks', () => {
    expect(visibleRuns([{ text: 'x', marks: { suggestionDelete: { sid: 's', author: 'u' }, bold: {} } }])).toEqual([{ text: 'x', marks: { bold: {} } }]);
    expect(isProposed({ kind: 'element', type: 'paragraph', attrs: { sg: 's' }, children: [] })).toBe(true);
  });

  it('gives a link only for a safe address and drops malformed blocks', () => {
    expect(hrefOf({ text: 'x', marks: { link: { href: 'https://example.test/a' } } })).toBe('https://example.test/a');
    expect(hrefOf({ text: 'x', marks: { link: { href: 'javascript:alert(1)' } } })).toBeUndefined();
    expect(readPublicBlocks([{ kind: 'evil' }, 5, null, { kind: 'text', runs: [] }])).toEqual([{ kind: 'text', runs: [] }]);
  });
});
