import { z } from 'zod';
import { parseWebServerEnv, type WebServerEnv } from './env.schema';

/** Server-only variables. Never import this from code that runs in the browser. */
const loadServer = (): WebServerEnv => {
  const parsed = parseWebServerEnv(process.env);
  if (!parsed.success) {
    process.stderr.write(`Invalid web server environment:\n${z.prettifyError(parsed.error)}\n`);
    return process.exit(1);
  }
  return Object.freeze(parsed.data);
};

export const serverEnv: WebServerEnv = loadServer();
