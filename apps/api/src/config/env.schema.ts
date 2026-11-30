import { z } from 'zod';
import { IP_LIMIT_VARS, REQUIRED_LIMIT_VARS } from '@docs/shared/limits/limit-names';

const posInt = z.coerce.number().int().positive();
const flag = (fallback: '0' | '1') => z.enum(['0', '1']).default(fallback).transform((v) => v === '1');
const splitCsv = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '');
const csv = (fallback: string) => z.string().default(fallback).transform(splitCsv);

const limitShape = Object.fromEntries([...REQUIRED_LIMIT_VARS, ...IP_LIMIT_VARS].map((name) => [name, posInt])) as Record<
  (typeof REQUIRED_LIMIT_VARS)[number] | (typeof IP_LIMIT_VARS)[number],
  typeof posInt
>;

/** Limits have no defaults here: every value must come from `.env`. Secrets have none either. */
export const apiEnvSchema = z.object({
  NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  INSTANCE_ID: z.string().min(1).default('api-local'),
  INTERNAL_PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  /** Host other api copies use to reach this one's internal port. */
  INTERNAL_HOST: z.string().min(1).default('127.0.0.1'),
  INTERNAL_SECRET: z.string().min(16),
  LEASE_TTL_MS: posInt.default(3000),
  LEASE_RENEW_MS: posInt.default(1000),
  LEASE_POLL_MS: posInt.default(500),
  FORWARD_TIMEOUT_MS: posInt.default(800),
  INSTANCE_HEARTBEAT_MS: posInt.default(1000),
  HOST_IDLE_RELEASE_MS: posInt.default(30_000),
  COMPACTION_EVERY_N_UPDATES: posInt.default(200),
  /** A mention notifies only if it still exists this long after it was typed. */
  MENTION_DELAY_MS: posInt.default(30_000),
  DATABASE_URL: z.string().url(),
  /** Connections this copy may hold open (Postgres allows 100 by default across all copies). */
  PG_POOL_MAX: posInt.default(10),
  /** A transaction left idle this long (the process froze) is ended by Postgres, which frees its locks. Keep it below the lease TTL. */
  PG_IDLE_TX_TIMEOUT_MS: posInt.default(1500),
  REDIS_URL: z.string().url().default('redis://redis:6379'),
  REDIS_KEY_PREFIX: z.string().default('app:'),
  REDIS_OP_TIMEOUT_MS: posInt.default(100),
  CORS_ORIGINS: csv('http://localhost:8080'),
  TRUSTED_PROXY_CIDRS: csv('127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16'),
  BODY_LIMIT_BYTES: posInt.default(1_048_576),
  JWT_ACCESS_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SEC: posInt.default(900),
  REFRESH_TOKEN_TTL_SEC: posInt.default(2_592_000),
  /** The same refresh token presented again this soon after its first use is two tabs racing, not theft. 0 turns the grace off. */
  REFRESH_REUSE_GRACE_SEC: z.coerce.number().int().min(0).max(60).default(10),
  /** How long the link in a confirmation mail works. */
  VERIFY_EMAIL_TTL_SEC: posInt.default(86_400),
  ARGON2_MEMORY_KIB: posInt.default(19_456),
  COOKIE_SECURE: flag('0'),
  SERVICE_ADMIN_EMAILS: csv('admin@example.test'),
  TRASH_RETENTION_DAYS: posInt.default(30),
  INVITATION_TTL_DAYS: posInt.default(7),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:8080'),
  S3_ENDPOINT: z.string().url().default('http://minio:9000'),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().min(3).default('docs'),
  S3_ACCESS_KEY: z.string().min(3),
  S3_SECRET_KEY: z.string().min(8),
  /** Signs the short-lived download links for files and exports. */
  SIGNED_LINK_SECRET: z.string().min(32),
  SIGNED_LINK_TTL_SEC: posInt.default(60),
  UPLOAD_MAX_BYTES: posInt.default(5_242_880),
  CLOCK_MODE: z.enum(['system', 'controlled']).default('system'),
  TEST_HOOKS: flag('0'),
  ...limitShape,
});

export type ApiEnv = Readonly<z.infer<typeof apiEnvSchema>>;

export const parseApiEnv = (source: Readonly<Record<string, string | undefined>>) => apiEnvSchema.safeParse(source);
