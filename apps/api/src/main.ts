import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { closeCore, createCore } from './bootstrap/core';
import { configureApp } from './bootstrap/configure-app';
import { useRealtime } from './bootstrap/realtime';
import { env } from './config/env';

const bootstrap = async (): Promise<void> => {
  const core = createCore(env);
  const app = await NestFactory.create(AppModule.register(core), { bodyParser: false, logger: ['error', 'warn', 'log'] });
  configureApp(app, core);
  useRealtime(app, core);
  app.enableShutdownHooks();
  await core.redis.connect().catch(() => undefined); // Redis may come up later: the limiter fails open meanwhile
  await app.listen(env.PORT, '0.0.0.0');
  new Logger('Bootstrap').log(`${env.INSTANCE_ID} listening on ${env.PORT}`);
  const stop = async (): Promise<void> => {
    await app.close();
    await closeCore(core);
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
};

bootstrap().catch((e: unknown) => {
  process.stderr.write(`Failed to start: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
