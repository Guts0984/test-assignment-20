import { describe, expect, it } from 'vitest';
import { parseWorkerEnv } from './env.schema';

describe('worker env', () => {
  it('fails without DATABASE_URL and names it', () => {
    const r = parseWorkerEnv({});
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('DATABASE_URL');
  });

  it('applies defaults only to non-sensitive variables', () => {
    const r = parseWorkerEnv({ DATABASE_URL: 'postgres://u:p@localhost:5432/app' });
    expect(r.success).toBe(true);
    expect(r.data?.OUTBOX_POLL_MS).toBe(500);
  });

  it('rejects a malformed number', () => {
    const r = parseWorkerEnv({ DATABASE_URL: 'postgres://u:p@localhost/app', OUTBOX_POLL_MS: 'soon' });
    expect(r.success).toBe(false);
  });
});
