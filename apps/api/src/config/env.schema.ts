import { z } from 'zod';
import { IP_LIMIT_VARS, REQUIRED_LIMIT_VARS } from '@docs/shared/limits/limit-names';

const posInt = z.coerce.number().int().positive();

const limitShape = Object.fromEntries(
  [...REQUIRED_LIMIT_VARS, ...IP_LIMIT_VARS].map((name) => [name, posInt]),
) as Record<(typeof REQUIRED_LIMIT_VARS)[number] | (typeof IP_LIMIT_VARS)[number], typeof posInt>;

/** Limits have no defaults here: every value must come from `.env`. */
export const apiEnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default('redis://redis:6379'),
  REDIS_KEY_PREFIX: z.string().default('app:'),
  ...limitShape,
});

export type ApiEnv = Readonly<z.infer<typeof apiEnvSchema>>;

export const parseApiEnv = (source: Readonly<Record<string, string | undefined>>) =>
  apiEnvSchema.safeParse(source);
