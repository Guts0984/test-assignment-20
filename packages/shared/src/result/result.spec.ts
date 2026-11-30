import { describe, expect, it } from 'vitest';
import { err, mapResult, ok, unwrapOr } from './result';

describe('Result', () => {
  it('maps only the ok branch', () => {
    expect(mapResult(ok(2), (n) => n * 2)).toEqual(ok(4));
    expect(mapResult(err('boom'), (n: number) => n * 2)).toEqual(err('boom'));
  });

  it('unwrapOr returns the fallback for errors', () => {
    expect(unwrapOr(ok(1), 9)).toBe(1);
    expect(unwrapOr(err('x'), 9)).toBe(9);
  });
});
