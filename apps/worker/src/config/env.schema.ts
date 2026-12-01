import { z } from 'zod';

const posInt = z.coerce.number().int().positive();
const flag = (fallback: '0' | '1') => z.enum(['0', '1']).default(fallback).transform((v) => v === '1');

/** Secrets (database, object storage) have no defaults. Everything else has a safe local default. */
export const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().url(),
  PG_POOL_MAX: posInt.default(10),
  WORKER_PG_IDLE_TX_TIMEOUT_MS: posInt.default(10_000),
  REDIS_URL: z.string().url().default('redis://redis:6379'),
  REDIS_KEY_PREFIX: z.string().default('app:'),
  BULLMQ_PREFIX: z.string().default('bull'),
  OUTBOX_POLL_MS: posInt.default(500),
  OUTBOX_VISIBILITY_MS: posInt.default(30_000),
  OUTBOX_MAX_ATTEMPTS: posInt.default(5),
  OUTBOX_BATCH: posInt.default(20),
  /** A job whose worker died is handed to another worker after about this long (BullMQ lock + stall check). */
  BULLMQ_LOCK_MS: posInt.default(30_000),
  BULLMQ_STALLED_MS: posInt.default(15_000),
  WORKER_CONCURRENCY: posInt.default(4),
  SMTP_HOST: z.string().default('mailpit'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  MAIL_FROM: z.string().default('docs@example.test'),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:8080'),
  S3_ENDPOINT: z.string().url().default('http://minio:9000'),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(3).default('docs'),
  S3_ACCESS_KEY: z.string().min(3),
  S3_SECRET_KEY: z.string().min(8),
  CLOCK_MODE: z.enum(['system', 'controlled']).default('system'),
  VERSION_ACTIVE_MS: posInt.default(600_000),
  VERSION_IDLE_MS: posInt.default(300_000),
  /** Also caps digests per person per hour, over all pages. */
  LIMIT_MAILS_PER_RECIPIENT_PER_HOUR: posInt.default(10),
  DIGEST_WINDOW_MS: posInt.default(600_000),
  TRASH_RETENTION_DAYS: posInt.default(30),
  TRASH_PURGE_EVERY_MS: posInt.default(3_600_000),
  PDF_TIMEOUT_MS: posInt.default(20_000),
  PDF_NO_SANDBOX: flag('0'),
  CHROMIUM_PATH: z.string().optional(),
});

export type WorkerEnv = Readonly<z.infer<typeof workerEnvSchema>>;

export const parseWorkerEnv = (source: Readonly<Record<string, string | undefined>>) => workerEnvSchema.safeParse(source);
