import { z } from 'zod';

export const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default('redis://redis:6379'),
  REDIS_KEY_PREFIX: z.string().default('app:'),
  BULLMQ_PREFIX: z.string().default('bull'),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(500),
  OUTBOX_VISIBILITY_MS: z.coerce.number().int().positive().default(30_000),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
});

export type WorkerEnv = Readonly<z.infer<typeof workerEnvSchema>>;

export const parseWorkerEnv = (source: Readonly<Record<string, string | undefined>>) =>
  workerEnvSchema.safeParse(source);
