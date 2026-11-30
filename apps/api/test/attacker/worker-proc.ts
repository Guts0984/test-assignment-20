import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTestkitEnv } from '@docs/testkit/env';
import type { WorkerContext } from '@docs/testkit/worker-context';

const WORKER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'worker');

export type WorkerProcess = {
  readonly index: number;
  readonly pid: () => number;
  readonly alive: () => boolean;
  /** `kill -9`, possibly in the middle of a job. */
  readonly kill: () => Promise<void>;
  readonly restart: () => Promise<void>;
  readonly logs: () => string;
};

export type WorkerFleet = { readonly workers: readonly WorkerProcess[]; readonly close: () => Promise<void> };

const spawnWorker = (index: number, env: NodeJS.ProcessEnv): Promise<{ child: ChildProcess; logs: () => string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: WORKER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`worker ${index} did not start:\n${out}`)), 30_000);
    const onData = (chunk: Buffer): void => {
      out += chunk.toString();
      if (out.includes('WORKER_READY')) {
        clearTimeout(timer);
        child.stdout?.off('data', onData);
        child.stdout?.on('data', (c: Buffer) => (out = (out + c.toString()).slice(-40_000)));
        child.stderr?.on('data', (c: Buffer) => (out = (out + c.toString()).slice(-40_000)));
        resolve({ child, logs: () => out });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`worker ${index} exited early (${code}):\n${out}`));
    });
  });

/** Starts real worker processes against the test's database and Redis namespace. */
export const startWorkers = async (ctx: WorkerContext, count: number, extra: Readonly<Record<string, string>> = {}): Promise<WorkerFleet> => {
  const t = loadTestkitEnv();
  const envFor = (): NodeJS.ProcessEnv => ({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: ctx.databaseUrl,
    REDIS_URL: ctx.redisUrl,
    REDIS_KEY_PREFIX: ctx.redisPrefix,
    BULLMQ_PREFIX: `${ctx.redisPrefix}bull`,
    SMTP_HOST: t.SMTP_HOST,
    SMTP_PORT: String(t.SMTP_PORT),
    S3_ENDPOINT: 'http://127.0.0.1:1',
    PG_POOL_MAX: '4',
    OUTBOX_POLL_MS: '100',
    OUTBOX_VISIBILITY_MS: '1500',
    CLOCK_MODE: 'controlled',
    BULLMQ_LOCK_MS: '2000',
    BULLMQ_STALLED_MS: '1000',
    ...extra,
  });
  const children: ChildProcess[] = [];
  const make = async (i: number): Promise<WorkerProcess> => {
    let current = await spawnWorker(i, envFor());
    children[i] = current.child;
    const self: WorkerProcess = {
      index: i,
      pid: () => current.child.pid ?? 0,
      alive: () => current.child.exitCode === null && current.child.signalCode === null,
      kill: () =>
        new Promise<void>((resolve) => {
          if (!self.alive()) return resolve();
          current.child.once('exit', () => resolve());
          current.child.kill('SIGKILL');
        }),
      restart: async () => {
        await self.kill();
        current = await spawnWorker(i, envFor());
        children[i] = current.child;
      },
      logs: () => current.logs(),
    };
    return self;
  };
  const workers = await Promise.all(Array.from({ length: count }, (_, i) => make(i)));
  return {
    workers,
    close: async () => {
      await Promise.all(workers.map((w) => w.kill()));
    },
  };
};
