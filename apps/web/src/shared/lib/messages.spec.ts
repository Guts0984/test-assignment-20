import { describe, expect, it } from 'vitest';
import { ERROR_CODE_LIST } from '@docs/shared/errors/codes';
import { messageFor } from './messages';

describe('messageFor', () => {
  it('has readable text for every code a person can meet in the interface', () => {
    for (const code of ['INVALID_CREDENTIALS', 'EMAIL_TAKEN', 'RATE_LIMITED', 'SUGGESTION_ALREADY_DECIDED', 'SECTION_PROTECTED', 'ACCESS_REVOKED']) {
      expect(ERROR_CODE_LIST).toContain(code);
      expect(messageFor(code)).not.toMatch(/^[A-Z_]+$/);
    }
  });

  it('never shows a raw code for an unknown one', () => {
    expect(messageFor('SOMETHING_NEW')).toBe('Something went wrong. Try again.');
    expect(messageFor('SOMETHING_NEW', 'Server said this')).toBe('Server said this');
  });
});
