import { z } from 'zod';

/** Server-only variables are validated apart from NEXT_PUBLIC_* so the latter can never leak a secret. */
export const webServerEnvSchema = z.object({
  /** Where `next dev` forwards /api and /socket.io when no nginx is in front (compose and tests always have nginx). */
  API_INTERNAL_URL: z.string().url().default('http://api1:3000'),
});

export const webPublicEnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  NEXT_PUBLIC_API_URL: z.string().default('/api'),
  NEXT_PUBLIC_WS_PATH: z.string().default('/socket.io'),
  NEXT_PUBLIC_TEST_HOOKS: z.enum(['0', '1']).default('0'),
  NEXT_PUBLIC_MAX_UPDATE_BYTES: z.coerce.number().int().positive().default(262_144),
});

export type WebServerEnv = Readonly<z.infer<typeof webServerEnvSchema>>;
export type WebPublicEnv = Readonly<z.infer<typeof webPublicEnvSchema>>;

export const parseWebServerEnv = (source: Readonly<Record<string, string | undefined>>) =>
  webServerEnvSchema.safeParse(source);

export const parseWebPublicEnv = (source: Readonly<Record<string, string | undefined>>) =>
  webPublicEnvSchema.safeParse(source);
