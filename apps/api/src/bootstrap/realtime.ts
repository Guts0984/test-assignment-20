import type { INestApplication } from '@nestjs/common';
import { RedisIoAdapter } from '../infra/redis-io.adapter';
import type { Core } from './core';

/** Attaches Socket.IO on top of Redis. Kept apart from configureApp so exporting the OpenAPI document opens no connections. */
export const useRealtime = (app: INestApplication, core: Core): RedisIoAdapter => {
  const { env } = core;
  const allowed = new Set(env.CORS_ORIGINS);
  const adapter = new RedisIoAdapter(app, env.REDIS_URL, env.REDIS_KEY_PREFIX, {
    // Refuse browsers on foreign origins at the handshake; tools without an Origin header still need a valid token.
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      cb(null, origin === undefined || allowed.has(origin));
    },
    maxHttpBufferSize: env.LIMIT_UPDATE_MAX_BYTES * 2 + 65_536,
    pingInterval: 5000,
    pingTimeout: 4000,
  });
  app.useWebSocketAdapter(adapter);
  return adapter;
};
