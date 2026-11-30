import { describe, expect, it } from 'vitest';
import { parseWorkerEnv } from './env.schema';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/app', S3_ACCESS_KEY: 'access', S3_SECRET_KEY: 'secret-key' };

describe('worker env', () => {
  it('requires the database url and the storage credentials, and names what is missing', () => {
    const r = parseWorkerEnv({});
    expect(r.success).toBe(false);
    const named = JSON.stringify(r.error?.issues);
    for (const k of ['DATABASE_URL', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']) expect(named).toContain(k);
  });

  it('applies defaults only to non-sensitive variables, with the rules from the assignment', () => {
    const r = parseWorkerEnv(base);
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ DIGEST_WINDOW_MS: 600_000, VERSION_ACTIVE_MS: 600_000, VERSION_IDLE_MS: 300_000, TRASH_RETENTION_DAYS: 30, OUTBOX_MAX_ATTEMPTS: 5 });
  });

  it('rejects malformed numbers and flags', () => {
    expect(parseWorkerEnv({ ...base, OUTBOX_POLL_MS: 'soon' }).success).toBe(false);
    expect(parseWorkerEnv({ ...base, PDF_NO_SANDBOX: 'yes' }).success).toBe(false);
    expect(parseWorkerEnv({ ...base, CLOCK_MODE: 'frozen' }).success).toBe(false);
  });
});
