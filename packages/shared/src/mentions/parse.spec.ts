import { describe, expect, it } from 'vitest';
import { parseCommentMentions, parseDocMentions, removedMentions } from './parse';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

const doc = (...mentions: { mid: string; userId: string }[]) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: mentions.map((attrs) => ({ type: 'mention', attrs })) }],
});

describe('mention parsing', () => {
  it('finds nested mention atoms and ignores malformed ones', () => {
    const d = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'mention', attrs: { mid: 'a', userId: U1 } }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { mid: 'b', userId: U2 } }] }] }] },
        { type: 'paragraph', content: [{ type: 'mention', attrs: { mid: 'c', userId: 'not-a-uuid' } }] },
        { type: 'paragraph', content: [{ type: 'mention' }] },
      ],
    };
    expect(parseDocMentions(d).map((m) => m.mentionId).sort()).toEqual(['a', 'b']);
  });

  it('one mention id is one mention even if repeated in the tree', () => {
    expect(parseDocMentions(doc({ mid: 'a', userId: U1 }, { mid: 'a', userId: U1 }))).toHaveLength(1);
  });

  it('survives garbage input', () => {
    for (const x of [null, undefined, 5, 'x', [], {}, { content: 7 }]) expect(() => parseDocMentions(x)).not.toThrow();
  });

  it('parses comment tokens, dedupes users and ignores non-uuid tokens', () => {
    const body = `hi @{${U1}} and @{${U1.toUpperCase()}} and @{${U2}} but not @{nope} or @name`;
    expect(parseCommentMentions(body)).toEqual([U1, U2]);
  });

  it('removedMentions reports only mentions that disappeared', () => {
    const before = parseDocMentions(doc({ mid: 'a', userId: U1 }, { mid: 'b', userId: U2 }));
    const after = parseDocMentions(doc({ mid: 'b', userId: U2 }));
    expect(removedMentions(before, after).map((m) => m.mentionId)).toEqual(['a']);
  });
});
