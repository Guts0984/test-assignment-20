import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IP_LIMIT_VARS, REQUIRED_LIMIT_VARS } from '@docs/shared/limits/limit-names';
import { parseApiEnv } from './env.schema';

const parseDotenv = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );

const example = parseDotenv(readFileSync(resolve(__dirname, '../../../../.env.example'), 'utf8'));

describe('api env', () => {
  it('accepts the committed .env.example', () => {
    const r = parseApiEnv(example);
    expect(r.success).toBe(true);
  });

  it('requires secrets: no default for DATABASE_URL', () => {
    const { DATABASE_URL: _omit, ...rest } = example;
    const r = parseApiEnv(rest);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('DATABASE_URL');
  });

  it.each([...REQUIRED_LIMIT_VARS, ...IP_LIMIT_VARS])('has no default for limit %s (must come from .env)', (name) => {
    const { [name]: _omit, ...rest } = example;
    const r = parseApiEnv(rest);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain(name);
  });

  it.each([...REQUIRED_LIMIT_VARS, ...IP_LIMIT_VARS])('rejects non-positive %s', (name) => {
    expect(parseApiEnv({ ...example, [name]: '0' }).success).toBe(false);
    expect(parseApiEnv({ ...example, [name]: 'abc' }).success).toBe(false);
  });

  it('documents every limit variable in .env.example', () => {
    for (const name of [...REQUIRED_LIMIT_VARS, ...IP_LIMIT_VARS]) expect(example).toHaveProperty(name);
  });
});
