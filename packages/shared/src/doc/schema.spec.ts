import { describe, expect, it } from 'vitest';
import { isSafeHref } from './schema';

describe('link sanitizer', () => {
  it.each(['https://example.com/a?b=c', 'http://localhost:3000', 'mailto:a@b.co'])('allows %s', (u) => {
    expect(isSafeHref(u)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:x',
    'file:///etc/passwd',
    '//evil.example',
    '/relative',
    '',
    'https://a b',
    `https://example.com/${'a'.repeat(3000)}`,
  ])('rejects %j', (u) => {
    expect(isSafeHref(u)).toBe(false);
  });

  it('rejects non-strings', () => {
    for (const x of [undefined, null, 1, {}, ['https://a.co']]) expect(isSafeHref(x)).toBe(false);
  });
});
