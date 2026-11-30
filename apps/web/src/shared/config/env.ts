import { z } from 'zod';
import { parseWebPublicEnv, parseWebServerEnv, type WebPublicEnv, type WebServerEnv } from './env.schema';

const fail = (label: string, error: z.ZodError): never => {
  process.stderr.write(`Invalid web ${label} environment:\n${z.prettifyError(error)}\n`);
  return process.exit(1);
};

const loadServer = (): WebServerEnv => {
  const parsed = parseWebServerEnv(process.env);
  return Object.freeze(parsed.success ? parsed.data : fail('server', parsed.error));
};

// Next inlines NEXT_PUBLIC_* only for literal `process.env.NEXT_PUBLIC_X` accesses.
const loadPublic = (): WebPublicEnv => {
  const parsed = parseWebPublicEnv({
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_WS_PATH: process.env.NEXT_PUBLIC_WS_PATH,
    NEXT_PUBLIC_TEST_HOOKS: process.env.NEXT_PUBLIC_TEST_HOOKS,
    NEXT_PUBLIC_MAX_UPDATE_BYTES: process.env.NEXT_PUBLIC_MAX_UPDATE_BYTES,
  });
  return Object.freeze(parsed.success ? parsed.data : fail('public', parsed.error));
};

export const publicEnv: WebPublicEnv = loadPublic();
export const serverEnv: WebServerEnv = loadServer();
