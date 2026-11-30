import { describe, expect, it } from 'vitest';
import { parseCommentMentions } from '@docs/shared/mentions/parse';
import { matchPeople, mentionQuery, parseBody, toMentionTokens } from './mentions';

const ann = { userId: '11111111-1111-4111-8111-111111111111', name: 'Ann' };
const annLee = { userId: '22222222-2222-4222-8222-222222222222', name: 'Ann Lee' };
const bob = { userId: '33333333-3333-4333-8333-333333333333', name: 'Bob Anders' };

describe('mentions in the interface', () => {
  it('starts at an @ after a space, a bracket or the start, never inside an email address', () => {
    expect(mentionQuery('hi @an')).toEqual({ query: 'an', length: 3 });
    expect(mentionQuery('@')).toEqual({ query: '', length: 1 });
    expect(mentionQuery('(@Ann L')).toEqual({ query: 'Ann L', length: 6 });
    expect(mentionQuery('mail me@example')).toBeUndefined();
    expect(mentionQuery('@ann and then')).toBeUndefined();
    expect(mentionQuery('no one')).toBeUndefined();
  });

  it('lists the best matches first and nothing that does not match', () => {
    expect(matchPeople([bob, annLee, ann], 'an').map((p) => p.name)).toEqual(['Ann', 'Ann Lee', 'Bob Anders']);
    expect(matchPeople([bob, ann], 'zzz')).toEqual([]);
  });

  it('turns picked names into tokens the server understands, and the longest name wins', () => {
    const body = toMentionTokens('hi @Ann Lee and @Ann, not @Bob Anders', [ann, annLee]);
    expect(parseCommentMentions(body)).toEqual([annLee.userId, ann.userId]);
    expect(parseBody(body, [ann, annLee])).toEqual([
      { kind: 'text', text: 'hi ' }, { kind: 'mention', name: 'Ann Lee' }, { kind: 'text', text: ' and ' }, { kind: 'mention', name: 'Ann' }, { kind: 'text', text: ', not @Bob Anders' },
    ]);
  });

  it('shows a person who left the team as "someone" and leaves malformed tokens as text', () => {
    expect(parseBody(`@{${bob.userId}} @{nope}`, [])).toEqual([{ kind: 'mention', name: 'someone' }, { kind: 'text', text: ' @{nope}' }]);
  });
});
