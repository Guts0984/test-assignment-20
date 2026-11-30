import { z } from 'zod';
import { parseWebPublicEnv, type WebPublicEnv } from './env.schema';

// Runs in the browser too, so a bad configuration is a thrown error, not a process exit.
const fail = (label: string, error: z.ZodError): never => {
  throw new Error(`Invalid web ${label} environment:\n${z.prettifyError(error)}`);
};

// Next inlines NEXT_PUBLIC_* only for literal `process.env.NEXT_PUBLIC_X` accesses.
const loadPublic = (): WebPublicEnv => {
  const parsed = parseWebPublicEnv({
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_WS_PATH: process.env.NEXT_PUBLIC_WS_PATH,
    NEXT_PUBLIC_TEST_HOOKS: process.env.NEXT_PUBLIC_TEST_HOOKS,
    NEXT_PUBLIC_MAX_UPDATE_BYTES: process.env.NEXT_PUBLIC_MAX_UPDATE_BYTES,
  });
  return Object.freeze(parsed.success ? parsed.data : fail('public', parsed.error));
};

export const publicEnv: WebPublicEnv = loadPublic();
