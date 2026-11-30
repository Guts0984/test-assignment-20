import { describe, expect, it } from 'vitest';
import { parseWebPublicEnv, parseWebServerEnv } from './env.schema';

describe('web env', () => {
  it('test hooks are off by default', () => {
    const r = parseWebPublicEnv({});
    expect(r.data?.NEXT_PUBLIC_TEST_HOOKS).toBe('0');
  });

  it('rejects an unknown test-hooks value', () => {
    expect(parseWebPublicEnv({ NEXT_PUBLIC_TEST_HOOKS: 'yes' }).success).toBe(false);
  });

  it('validates the server url', () => {
    expect(parseWebServerEnv({ API_INTERNAL_URL: 'not a url' }).success).toBe(false);
    expect(parseWebServerEnv({}).success).toBe(true);
  });
});
