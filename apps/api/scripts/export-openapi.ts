import 'reflect-metadata';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { buildOpenApi, configureApp } from '../src/bootstrap/configure-app';
import { createCore } from '../src/bootstrap/core';
import { parseApiEnv } from '../src/config/env.schema';

/**
 * Writes the OpenAPI document of the real application to a file. Connections are lazy, so no
 * database or Redis is needed: the environment below only has to be well-formed.
 */
const placeholder = {
  DATABASE_URL: 'postgres://placeholder:placeholder@localhost:5432/placeholder',
  JWT_ACCESS_SECRET: 'placeholder-secret-placeholder-secret-0123',
  INTERNAL_SECRET: 'placeholder-internal-secret',
  S3_ACCESS_KEY: 'placeholder', S3_SECRET_KEY: 'placeholder-secret', SIGNED_LINK_SECRET: 'placeholder-signed-link-secret-0123456789',
  LIMIT_UPDATES_PER_SEC: '1', LIMIT_UPDATES_BURST: '1', LIMIT_UPDATE_MAX_BYTES: '1',
  LIMIT_LOGIN_PER_ACCOUNT_IP: '1', LIMIT_LOGIN_WINDOW_SEC: '1', LIMIT_REGISTER_PER_HOUR: '1', LIMIT_INVITES_PER_HOUR: '1',
  LIMIT_INVITES_PER_RECIPIENT_PER_DAY: '1', LIMIT_TEAMS_PER_DAY: '1', LIMIT_MAILS_PER_RECIPIENT_PER_HOUR: '1',
  IP_LIMIT_LOGIN_PER_MIN: '1', IP_LIMIT_PASSWORD_RESET_PER_HOUR: '1', IP_LIMIT_VERIFY_PER_HOUR: '1', IP_LIMIT_UPLOAD_PER_MIN: '1',
  IP_LIMIT_SEARCH_PER_MIN: '1', IP_LIMIT_EXPORT_PER_HOUR: '1', IP_LIMIT_WS_HANDSHAKE_PER_MIN: '1',
};

const main = async (): Promise<void> => {
  const out = process.argv[2];
  if (!out) throw new Error('usage: export-openapi.ts <output.json>');
  const parsed = parseApiEnv(placeholder);
  if (!parsed.success) throw new Error('placeholder env is invalid');
  const core = createCore(Object.freeze(parsed.data));
  const app = await NestFactory.create(AppModule.register(core), { bodyParser: false, logger: false });
  configureApp(app, core);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(buildOpenApi(app), null, 2)}\n`);
  await app.close();
  core.redis.disconnect();
  await core.pool.end();
};

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(1);
});
