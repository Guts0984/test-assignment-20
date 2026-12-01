import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { WorkerContext } from '@docs/testkit/worker-context';
import { AppModule } from '../../src/app.module';
import type { RevocationPort } from '../../src/modules/acl/domain/acl-service';
import { configureApp } from '../../src/bootstrap/configure-app';
import { useRealtime } from '../../src/bootstrap/realtime';
import { closeCore, createCore, type Core } from '../../src/bootstrap/core';
import type { Storage } from '../../src/infra/storage';
import { parseApiEnv } from '../../src/config/env.schema';

/** The "test" profile: limits so loose that acceptance scenarios never trip them. */
export const LOOSE_LIMITS: Readonly<Record<string, string>> = {
  LIMIT_UPDATES_PER_SEC: '100000',
  LIMIT_UPDATES_BURST: '100000',
  LIMIT_UPDATE_MAX_BYTES: '4194304',
  LIMIT_LOGIN_PER_ACCOUNT_IP: '100000',
  LIMIT_LOGIN_WINDOW_SEC: '900',
  LIMIT_REGISTER_PER_HOUR: '100000',
  LIMIT_INVITES_PER_HOUR: '100000',
  LIMIT_INVITES_PER_RECIPIENT_PER_DAY: '100000',
  LIMIT_TEAMS_PER_DAY: '100000',
  LIMIT_MAILS_PER_RECIPIENT_PER_HOUR: '100000',
  IP_LIMIT_LOGIN_PER_MIN: '100000',
  IP_LIMIT_PASSWORD_RESET_PER_HOUR: '100000',
  IP_LIMIT_VERIFY_PER_HOUR: '100000',
  IP_LIMIT_UPLOAD_PER_MIN: '100000',
  IP_LIMIT_SEARCH_PER_MIN: '100000',
  IP_LIMIT_EXPORT_PER_HOUR: '100000',
  IP_LIMIT_WS_HANDSHAKE_PER_MIN: '100000',
};

/** The "limiter" profile: strict values for the limiter tests. */
export const STRICT_LIMITS: Readonly<Record<string, string>> = {
  ...LOOSE_LIMITS,
  LIMIT_LOGIN_PER_ACCOUNT_IP: '3',
  LIMIT_LOGIN_WINDOW_SEC: '60',
  LIMIT_REGISTER_PER_HOUR: '3',
  LIMIT_INVITES_PER_HOUR: '3',
  IP_LIMIT_LOGIN_PER_MIN: '10',
  IP_LIMIT_PASSWORD_RESET_PER_HOUR: '3',
};

export type RunningApi = {
  readonly baseUrl: string;
  readonly core: Core;
  readonly app: INestApplication;
  readonly close: () => Promise<void>;
};

export const startApi = async (
  ctx: WorkerContext,
  overrides: Readonly<Record<string, string>> = {},
  revocation?: RevocationPort,
  opts: { connectRedis?: boolean; storage?: Storage } = {},
): Promise<RunningApi> => {
  const parsed = parseApiEnv({
    ...process.env,
    DATABASE_URL: ctx.databaseUrl,
    REDIS_URL: ctx.redisUrl,
    REDIS_KEY_PREFIX: ctx.redisPrefix,
    PORT: '0',
    CLOCK_MODE: 'controlled',
    TEST_HOOKS: '1',
    S3_ACCESS_KEY: 'test-access-key',
    S3_SECRET_KEY: 'test-secret-key',
    SIGNED_LINK_SECRET: 'test-signed-link-secret-0123456789abcdef',
    ARGON2_MEMORY_KIB: '4096',
    PG_POOL_MAX: '6',
    TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
    INTERNAL_PORT: '0',
    LEASE_POLL_MS: '200',
    FORWARD_TIMEOUT_MS: '500',
    NODE_ENV: 'test',
    ...LOOSE_LIMITS,
    ...overrides,
  });
  if (!parsed.success) throw new Error(`Invalid test env: ${JSON.stringify(parsed.error.issues)}`);
  const core = createCore(Object.freeze(parsed.data), opts.storage);
  if (opts.connectRedis !== false) await core.redis.connect();
  const app = await NestFactory.create(AppModule.register(core, revocation), { bodyParser: false, logger: ['error'] });
  configureApp(app, core);
  useRealtime(app, core);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    core,
    app,
    close: async () => {
      await app.close();
      await closeCore(core);
    },
  };
};
