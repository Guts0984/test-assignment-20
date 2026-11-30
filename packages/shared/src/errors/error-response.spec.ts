import { describe, expect, it } from 'vitest';
import { ERROR_CODES, ERROR_CODE_LIST, statusOf } from './codes';
import { errorResponseSchema } from './error-response';

describe('error contract', () => {
  it('every code has a valid HTTP error status', () => {
    for (const code of ERROR_CODE_LIST) {
      expect(statusOf(code)).toBeGreaterThanOrEqual(400);
      expect(statusOf(code)).toBeLessThan(600);
    }
  });

  it('accepts a well-formed error and rejects an unknown code', () => {
    const good = { error: { code: 'NOT_FOUND', message: 'No such page', status: ERROR_CODES.NOT_FOUND } };
    expect(errorResponseSchema.safeParse(good).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { ...good.error, code: 'Internal server error' } }).success).toBe(false);
  });

  it('carries per-field details for forms', () => {
    const r = errorResponseSchema.safeParse({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Invalid input',
        status: 400,
        details: [{ field: 'email', code: 'VALIDATION_FAILED', message: 'Enter a valid email' }],
      },
    });
    expect(r.success).toBe(true);
  });
});
