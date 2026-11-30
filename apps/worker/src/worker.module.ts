import { Inject, Injectable, Module, type DynamicModule, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { WorkerRuntime } from './worker.runtime';

const RUNTIME = 'WORKER_RUNTIME';

@Injectable()
export class WorkerLifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  constructor(@Inject(RUNTIME) private readonly runtime: WorkerRuntime) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.runtime.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.runtime.stop();
  }
}

@Module({})
export class WorkerModule {
  static register(runtime: WorkerRuntime): DynamicModule {
    return { module: WorkerModule, providers: [{ provide: RUNTIME, useValue: runtime }, WorkerLifecycle] };
  }
}
