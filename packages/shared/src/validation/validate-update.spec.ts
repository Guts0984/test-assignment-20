import fc from 'fast-check';
import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../access/roles';
import { appendBlock, block, captureUpdate, cloneDoc, element, fragmentOf, mustCapture, newDoc, requireBlock, requireText, textNode } from '../doc/build';
import { MARK_DELETE, MARK_INSERT } from '../doc/schema';
import { validateUpdate } from './validate-update';
import type { Sender } from './types';

const OWNER = 'user-owner';
const ED = 'user-editor';
const ED2 = 'user-editor2';
const COM = 'user-commenter';
const SID = 'section-1';

const ids = { [OWNER]: 1, [ED]: 2, [ED2]: 3, [COM]: 4 } as const;

const sender = (userId: keyof typeof ids, role: Role): Sender => ({ userId, role, allowedClientIds: new Set([ids[userId]]) });

let base: Y.Doc;
const protections = new Map<string, ReadonlySet<string>>([[SID, new Set([ED2])]]);

beforeEach(() => {
  base = newDoc(1000);
  captureUpdate(base, () => {
    appendBlock(base, block('b1', 'hello world'));
    appendBlock(base, block('b2', 'secret text', { sid: SID }));
    appendBlock(base, block('b3', 'more secret', { sid: SID }));
    appendBlock(base, block('b4', 'tail'));
    appendBlock(base, block('b5', 'end'));
  });
});

/** What a client does: clone the server doc under its own client id, edit, and ship the update. */
const edit = (userId: keyof typeof ids, fn: (doc: Y.Doc) => void): Uint8Array => {
  const doc = cloneDoc(base);
  doc.clientID = ids[userId];
  const u = captureUpdate(doc, () => fn(doc));
  if (!u) throw new Error('edit produced no update');
  return u;
};

const run = (s: Sender, update: Uint8Array, opts: { banned?: boolean } = {}) =>
  validateUpdate({
    base,
    update,
    sender: s,
    directEditBanned: opts.banned ?? false,
    protections,
    maxUpdateBytes: 1_000_000,
    maxStructs: 10_000,
  });

const codeOf = (r: ReturnType<typeof run>) => (r.ok ? 'OK' : r.error.code);
const stateBefore = () => Buffer.from(Y.encodeStateAsUpdate(base)).toString('hex');

describe('validateUpdate: roles and ids', () => {
  it('accepts a normal edit in an unprotected block', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').insert(5, ' brave'));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('OK');
  });

  it.each(['viewer', 'commenter'] as const)('rejects any update from a %s', (role) => {
    const u = edit(COM, (d) => requireText(d, 'b1').insert(0, 'x'));
    expect(codeOf(run(sender(COM, role), u))).toBe('ROLE_FORBIDDEN');
  });

  it('rejects content written under a client id that is not registered to the sender', () => {
    const forged = edit(ED2, (d) => requireText(d, 'b1').insert(0, 'x')); // written as client 3
    expect(codeOf(run(sender(ED, 'editor'), forged))).toBe('CLIENT_ID_FORBIDDEN');
  });

  it('rejects an oversize update before decoding it', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').insert(0, 'x'.repeat(5000)));
    const r = validateUpdate({ base, update: u, sender: sender(ED, 'editor'), directEditBanned: false, protections, maxUpdateBytes: 1000, maxStructs: 10 });
    expect(codeOf(r)).toBe('UPDATE_TOO_LARGE');
  });

  it('never throws on arbitrary bytes and never accepts garbage that changes nothing valid', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        const before = stateBefore();
        const r = run(sender(ED, 'editor'), bytes);
        expect(typeof r.ok).toBe('boolean');
        expect(stateBefore()).toBe(before);
      }),
      { numRuns: 300 },
    );
  });

  it('reports an update with missing dependencies instead of applying it', () => {
    const doc = cloneDoc(base);
    doc.clientID = ids[ED];
    const first = mustCapture(doc, () => requireText(doc, 'b1').insert(0, 'a'));
    const second = mustCapture(doc, () => requireText(doc, 'b1').insert(1, 'b'));
    expect(first.byteLength).toBeGreaterThan(0);
    expect(codeOf(run(sender(ED, 'editor'), second))).toBe('MISSING_DEPS');
  });

  it('rejects writes to any root type other than the document body', () => {
    const u = edit(ED, (d) => d.getMap('evil').set('k', 'v'));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('FOREIGN_ROOT');
  });

  it('does not modify the base document, accepted or not', () => {
    const before = stateBefore();
    run(sender(ED, 'editor'), edit(ED, (d) => requireText(d, 'b1').insert(0, 'ok')));
    run(sender(ED, 'editor'), edit(ED, (d) => requireText(d, 'b2').insert(0, 'no')));
    expect(stateBefore()).toBe(before);
  });
});

describe('validateUpdate: protected sections', () => {
  it('rejects typing into a protected block', () => {
    const u = edit(ED, (d) => requireText(d, 'b2').insert(3, 'XX'));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects deleting text inside a protected block', () => {
    const u = edit(ED, (d) => requireText(d, 'b2').delete(0, 3));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects formatting a protected block', () => {
    const u = edit(ED, (d) => requireText(d, 'b2').format(0, 3, { bold: {} }));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects changing an attribute of a protected block', () => {
    const u = edit(ED, (d) => requireBlock(d, 'b2').setAttribute('level', 2 as unknown as string));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects deleting a protected block', () => {
    const u = edit(ED, (d) => {
      const i = fragmentOf(d).toArray().indexOf(requireBlock(d, 'b2'));
      fragmentOf(d).delete(i, 1);
    });
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects a mixed update touching allowed and protected blocks, whole', () => {
    const u = edit(ED, (d) => {
      requireText(d, 'b1').insert(0, 'allowed ');
      requireText(d, 'b2').insert(0, 'forbidden ');
    });
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects removing the section attribute (unprotecting) by a non-owner', () => {
    const u = edit(ED, (d) => requireBlock(d, 'b2').removeAttribute('sid'));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SECTION_PROTECTED');
  });

  it('rejects an editor creating a new protected section, and a block that claims an existing one outside it', () => {
    const mk = edit(ED, (d) => requireBlock(d, 'b1').setAttribute('sid', 'new-section'));
    expect(codeOf(run(sender(ED, 'editor'), mk))).toBe('SECTION_PROTECTED');
    const claim = edit(ED, (d) => fragmentOf(d).insert(1, [block('x', 'claimed', { sid: SID })]));
    expect(codeOf(run(sender(ED, 'editor'), claim))).toBe('SECTION_PROTECTED');
  });

  it('rejects inserting a block between two blocks of the same section; the allowed editor must keep it in the section', () => {
    const between = (attrs: Record<string, string>) => (d: Y.Doc) => {
      const i = fragmentOf(d).toArray().indexOf(requireBlock(d, 'b3'));
      fragmentOf(d).insert(i, [block('n', 'new', attrs)]); // between b2 and b3, both in the section
    };
    expect(codeOf(run(sender(ED, 'editor'), edit(ED, between({}))))).toBe('SECTION_PROTECTED');
    expect(codeOf(run(sender(ED2, 'editor'), edit(ED2, between({}))))).toBe('SECTION_PROTECTED');
    expect(codeOf(run(sender(ED2, 'editor'), edit(ED2, between({ sid: SID }))))).toBe('OK');
  });

  it('lets the owner and a permitted editor change the section', () => {
    const typing = (u: keyof typeof ids) => edit(u, (d) => requireText(d, 'b2').insert(3, 'ok'));
    expect(codeOf(run(sender(OWNER, 'owner'), typing(OWNER)))).toBe('OK');
    expect(codeOf(run(sender(ED2, 'editor'), typing(ED2)))).toBe('OK');
  });

  it('lets the owner protect and unprotect', () => {
    const protect = edit(OWNER, (d) => requireBlock(d, 'b1').setAttribute('sid', 'another'));
    expect(codeOf(run(sender(OWNER, 'owner'), protect))).toBe('OK');
    const unprotect = edit(OWNER, (d) => requireBlock(d, 'b2').removeAttribute('sid'));
    expect(codeOf(run(sender(OWNER, 'owner'), unprotect))).toBe('OK');
  });

  it('allows inserting at the edge of a section, outside it', () => {
    const after = edit(ED, (d) => {
      const i = fragmentOf(d).toArray().indexOf(requireBlock(d, 'b3'));
      fragmentOf(d).insert(i + 1, [block('n', 'edge')]);
    });
    expect(codeOf(run(sender(ED, 'editor'), after))).toBe('OK');
  });
});

describe('validateUpdate: document shape', () => {
  const asMark = (v: unknown) => v as Record<string, unknown>;

  it('rejects javascript: links in marks', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').format(0, 3, { link: asMark({ href: 'javascript:alert(1)' }) }));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('INVALID_DOCUMENT_SHAPE');
  });

  it('accepts a safe link', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').format(0, 3, { link: asMark({ href: 'https://example.com' }) }));
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('OK');
  });

  it('rejects unknown nodes, unknown attributes and unknown marks', () => {
    const node = edit(ED, (d) => fragmentOf(d).insert(0, [element('script', { bid: 'x' }, [textNode('alert(1)')])]));
    expect(codeOf(run(sender(ED, 'editor'), node))).toBe('INVALID_DOCUMENT_SHAPE');
    const attr = edit(ED, (d) => fragmentOf(d).insert(0, [block('x', 'a', { onclick: 'alert(1)' })]));
    expect(codeOf(run(sender(ED, 'editor'), attr))).toBe('INVALID_DOCUMENT_SHAPE');
    const mark = edit(ED, (d) => requireText(d, 'b1').format(0, 2, { blink: {} }));
    expect(codeOf(run(sender(ED, 'editor'), mark))).toBe('INVALID_DOCUMENT_SHAPE');
  });

  it('rejects absurd nesting', () => {
    const u = edit(ED, (d) => {
      let el = element('blockquote');
      for (let i = 0; i < 30; i++) el = element('blockquote', {}, [el]);
      fragmentOf(d).insert(0, [el]);
    });
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('INVALID_DOCUMENT_SHAPE');
  });

  it('rejects an image without a file id and an image pointing at a url', () => {
    const noId = edit(ED, (d) => fragmentOf(d).insert(0, [element('image', { bid: 'i' })]));
    expect(codeOf(run(sender(ED, 'editor'), noId))).toBe('INVALID_DOCUMENT_SHAPE');
    const url = edit(ED, (d) => fragmentOf(d).insert(0, [element('image', { bid: 'i', fileId: 'f', src: 'http://169.254.169.254/' })]));
    expect(codeOf(run(sender(ED, 'editor'), url))).toBe('INVALID_DOCUMENT_SHAPE');
  });

  it('accepts an image only by the id of an uploaded file, never a url or any other string', () => {
    const odd = edit(ED, (d) => fragmentOf(d).insert(0, [element('image', { bid: 'i', fileId: 'http://127.0.0.1:9/x', alt: '' })]));
    expect(codeOf(run(sender(ED, 'editor'), odd))).toBe('INVALID_DOCUMENT_SHAPE');
    const good = edit(ED, (d) => fragmentOf(d).insert(0, [element('image', { bid: 'i', fileId: '0b6d6a52-5b0e-4c1c-9d3e-2f3a4b5c6d7e', alt: '' })]));
    expect(run(sender(ED, 'editor'), good).ok).toBe(true);
  });
});

describe('validateUpdate: direct-edit ban and suggestions', () => {
  const ban = { banned: true };
  const suggestInsert = (userId: string, sid: string) => ({ [MARK_INSERT]: { sid, author: userId } });
  const suggestDelete = (userId: string, sid: string) => ({ [MARK_DELETE]: { sid, author: userId } });

  it('rejects a plain direct edit under the ban', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').insert(0, 'direct '));
    expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('DIRECT_EDIT_BANNED');
  });

  it('rejects deleting text directly under the ban', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').delete(0, 2));
    expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('DIRECT_EDIT_BANNED');
  });

  it('accepts a suggested insertion under the ban and reports the new suggestion', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').insert(5, ' brave', suggestInsert(ED, '00000000-0000-4000-8000-000000000001')));
    const r = run(sender(ED, 'editor'), u, ban);
    expect(r.ok && r.value.newSuggestions).toEqual([{ sid: '00000000-0000-4000-8000-000000000001', authorId: ED }]);
  });

  it('accepts a suggested deletion (mark only) under the ban', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').format(0, 5, suggestDelete(ED, '00000000-0000-4000-8000-000000000002')));
    expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('OK');
  });

  it('rejects a suggestion that claims another author', () => {
    const u = edit(ED, (d) => requireText(d, 'b1').insert(5, ' x', suggestInsert(OWNER, '00000000-0000-4000-8000-000000000003')));
    expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('SUGGESTION_AUTHOR_FORGED');
    expect(codeOf(run(sender(ED, 'editor'), u))).toBe('SUGGESTION_AUTHOR_FORGED'); // also without the ban
  });

  it('a mixed update (suggestion plus a direct edit) is rejected whole under the ban', () => {
    const u = edit(ED, (d) => {
      requireText(d, 'b1').insert(5, ' ok', suggestInsert(ED, '00000000-0000-4000-8000-000000000004'));
      requireText(d, 'b4').insert(0, 'direct ');
    });
    expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('DIRECT_EDIT_BANNED');
  });

  it('the owner is exempt from the ban', () => {
    const u = edit(OWNER, (d) => requireText(d, 'b1').insert(0, 'direct '));
    expect(codeOf(run(sender(OWNER, 'owner'), u, ban))).toBe('OK');
  });

  describe('with an existing suggestion by the owner', () => {
    beforeEach(() => {
      const t = requireText(base, 'b1');
      captureUpdate(base, () => {
        t.insert(5, ' NEW', suggestInsert(OWNER, '00000000-0000-4000-8000-0000000000a1'));
        t.format(0, 2, suggestDelete(OWNER, '00000000-0000-4000-8000-0000000000a2'));
      });
    });

    it('lets another person edit the text of the suggestion even under the ban', () => {
      const u = edit(ED, (d) => requireText(d, 'b1').insert(7, 'X', suggestInsert(OWNER, '00000000-0000-4000-8000-0000000000a1')));
      expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('OK');
    });

    it("rejects un-marking someone else's suggested deletion under the ban", () => {
      const u = edit(ED, (d) => requireText(d, 'b1').format(0, 2, { [MARK_DELETE]: null }));
      expect(codeOf(run(sender(ED, 'editor'), u, ban))).toBe('DIRECT_EDIT_BANNED');
    });
  });
});
