import { describe, expect, it } from 'vitest';
import { assertTestDatabase, assertTestRedisPrefix, databaseNameOf } from './guard';

describe('test environment guard', () => {
  it('extracts the database name', () => {
    expect(databaseNameOf('postgres://u:p@h:5432/app_test_x')).toBe('app_test_x');
  });

  it.each(['postgres://u:p@h/app', 'postgres://u:p@h/app_perf', 'postgres://u:p@h/postgres', 'postgres://u:p@h/'])(
    'refuses %s',
    (url) => {
      expect(() => assertTestDatabase(url)).toThrow(/Refusing/);
    },
  );

  it('accepts per-worker test databases', () => {
    expect(() => assertTestDatabase('postgres://u:p@h/app_test_run1_w2')).not.toThrow();
  });

  it('refuses a Redis prefix that could touch real keys', () => {
    expect(() => assertTestRedisPrefix('app:')).toThrow(/Refusing/);
    expect(() => assertTestRedisPrefix('')).toThrow(/Refusing/);
    expect(() => assertTestRedisPrefix('test:r:1:')).not.toThrow();
  });
});
