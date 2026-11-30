import { z } from 'zod';
import { parseApiEnv, type ApiEnv } from './env.schema';

const load = (): ApiEnv => {
  const parsed = parseApiEnv(process.env);
  if (!parsed.success) {
    process.stderr.write(`Invalid api environment:\n${z.prettifyError(parsed.error)}\n`);
    process.exit(1);
  }
  return Object.freeze(parsed.data);
};

export const env: ApiEnv = load();
