import type { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { ServerOptions } from 'socket.io';

/** Socket.IO over Redis, so a broadcast from any api copy reaches the sockets connected to every copy. */
export class RedisIoAdapter extends IoAdapter {
  private readonly pub: Redis;
  private readonly sub: Redis;

  constructor(app: INestApplication, redisUrl: string, private readonly channelPrefix: string, private readonly serverOptions: Partial<ServerOptions>) {
    super(app);
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.sub = this.pub.duplicate();
    for (const c of [this.pub, this.sub]) c.on('error', () => undefined); // an outage must not crash the process
  }

  override createIOServer(port: number, options?: ServerOptions) {
    const server = super.createIOServer(port, { ...options, ...this.serverOptions });
    // Channels carry the key prefix, so deployments (and test runs) sharing one Redis never hear each other, and
    // a request to the cluster gives up quickly on a node that does not answer.
    server.adapter(createAdapter(this.pub, this.sub, { key: `${this.channelPrefix}sio`, requestsTimeout: 1000 }));
    return server;
  }

  override async close(server: Parameters<IoAdapter['close']>[0]): Promise<void> {
    await super.close(server);
    this.pub.disconnect();
    this.sub.disconnect();
  }
}
