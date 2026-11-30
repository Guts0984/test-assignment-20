import { describe, expect, it } from 'vitest';
import { appendBlock, block, element, newDoc, fragmentOf, textNode } from '../doc/build';
import { readBlocks } from '../doc/model';
import { mentionsOfFragment } from '../mentions/from-model';
import { toHtml, toMarkdown } from './render';

const U = '11111111-1111-4111-8111-111111111111';

const sample = () => {
  const d = newDoc(1);
  appendBlock(d, element('heading', { bid: 'h', level: 2 }, [textNode('Plan <b>one</b>')]));
  appendBlock(d, block('p', 'Hello *world* with `ticks` and a | pipe'));
  appendBlock(d, element('bulletList', { bid: 'l' }, [element('listItem', {}, [element('paragraph', {}, [textNode('first')])]), element('listItem', {}, [element('paragraph', {}, [textNode('second')])])]));
  appendBlock(d, element('taskList', { bid: 't' }, [element('taskItem', { checked: true }, [element('paragraph', {}, [textNode('done')])]), element('taskItem', { checked: false }, [element('paragraph', {}, [textNode('todo')])])]));
  appendBlock(d, element('codeBlock', { bid: 'c', language: 'ts' }, [textNode('const a = "<script>";')]));
  return d;
};

describe('markdown export', () => {
  it('renders headings, lists, tasks and code, escaping user text', () => {
    const md = toMarkdown('My <doc>', readBlocks(fragmentOf(sample())));
    expect(md).toContain('# My \\<doc\\>');
    expect(md).toContain('## Plan \\<b\\>one\\</b\\>');
    expect(md).toContain('Hello \\*world\\* with \\`ticks\\` and a \\| pipe');
    expect(md).toContain('- first\n- second');
    expect(md).toContain('- [x] done\n- [ ] todo');
    expect(md).toContain('```ts\nconst a = "<script>";\n```');
  });

  it('drops unsafe links and text proposed for deletion', () => {
    const d = newDoc(1);
    const t = textNode('click here and also removed');
    appendBlock(d, element('paragraph', { bid: 'p' }, [t]));
    t.format(0, 10, { link: { href: 'javascript:alert(1)' } });
    t.format(15, 12, { suggestionDelete: { sid: 's', author: 'a' } });
    const md = toMarkdown('t', readBlocks(fragmentOf(d)));
    expect(md).not.toContain('javascript');
    expect(md).not.toContain('removed');
    expect(md).toContain('click here');
  });
});

describe('html export for the PDF renderer', () => {
  it('escapes everything and allows no external resources', () => {
    const html = toHtml('<img src=x onerror=alert(1)>', readBlocks(fragmentOf(sample())));
    expect(html).not.toMatch(/<img src=x/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("default-src 'none'");
  });

  it('only includes images the caller resolved, and escapes the source', () => {
    const d = newDoc(1);
    appendBlock(d, element('image', { bid: 'i', fileId: 'f1', alt: 'a "quote"' }));
    appendBlock(d, element('image', { bid: 'j', fileId: 'unknown' }));
    const html = toHtml('t', readBlocks(fragmentOf(d)), (id) => (id === 'f1' ? 'data:image/png;base64,AAAA' : undefined));
    expect(html).toContain('<img src="data:image/png;base64,AAAA" alt="a &quot;quote&quot;">');
    expect(html.match(/<img /g)).toHaveLength(1);
  });
});

describe('mentions in a document', () => {
  it('finds mention atoms anywhere in the tree and ignores malformed ones', () => {
    const d = newDoc(1);
    appendBlock(d, element('paragraph', { bid: 'p' }, [textNode('hi '), element('mention', { mid: 'm1', userId: U, label: 'Ann' })]));
    appendBlock(d, element('bulletList', { bid: 'l' }, [element('listItem', {}, [element('paragraph', {}, [element('mention', { mid: 'm2', userId: 'nope', label: 'x' })])])]));
    expect(mentionsOfFragment(fragmentOf(d)).map((m) => m.mentionId)).toEqual(['m1']);
  });
});
