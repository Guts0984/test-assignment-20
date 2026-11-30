import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { TOKENS } from '../../common/tokens';
import type { SyncRuntime } from './sync.runtime';

/** Starts the realtime side once the app is up, and stops it first on shutdown. */
@Injectable()
export class SyncLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(TOKENS.SYNC_RUNTIME) private readonly runtime: SyncRuntime) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.runtime.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.runtime.stop();
  }
}
