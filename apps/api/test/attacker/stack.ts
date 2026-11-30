import { spawn, type ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerContext } from '@docs/testkit/worker-context';
import { LOOSE_LIMITS } from './app';

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export type ApiProcess = {
  readonly index: number;
  readonly instanceId: string;
  readonly baseUrl: string;
  readonly internalAddr: string;
  readonly pid: () => number;
  /** Freezes the process, like `docker pause`. */
  readonly stop: () => void;
  readonly cont: () => void;
  /** `kill -9`. */
  readonly kill: () => Promise<void>;
  readonly restart: () => Promise<void>;
  readonly alive: () => boolean;
  /** Everything the process has printed so far (for explaining a failure). */
  readonly logs: () => string;
};

export type Stack = {
  readonly apis: readonly ApiProcess[];
  readonly api: (i: number) => ApiProcess;
  /** Which copy currently holds the lease of a document, read from Postgres. */
  readonly ownerOf: (docId: string) => Promise<ApiProcess | undefined>;
  readonly close: () => Promise<void>;
};

const spawnApi = (index: number, env: NodeJS.ProcessEnv): Promise<{ child: ChildProcess; http: number; internal: string; logs: () => string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], { cwd: API_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => reject(new Error(`api ${index} did not start:\n${out}`)), 30_000);
    const onData = (chunk: Buffer): void => {
      out += chunk.toString();
      const m = /API_READY http=(\d+) internal=(\S+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        child.stdout?.off('data', onData);
        child.stdout?.on('data', (c: Buffer) => (out = (out + c.toString()).slice(-60_000)));
        child.stderr?.on('data', (c: Buffer) => (out = (out + c.toString()).slice(-60_000)));
        resolve({ child, http: Number(m[1]), internal: m[2] ?? '', logs: () => out });
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`api ${index} exited early (${code}):\n${out}`));
    });
  });

/** Starts real api copies as child processes on ephemeral ports, against the worker's database and Redis. */
export const startStack = async (
  ctx: WorkerContext,
  opts: { apis: number; env?: Readonly<Record<string, string>>; redisUrl?: string; redisPrefix?: string },
): Promise<Stack> => {
  const envFor = (i: number): NodeJS.ProcessEnv => ({
    ...process.env,
    ...LOOSE_LIMITS,
    NODE_ENV: 'test',
    TEST_HOOKS: '1', // the test-support routes (the mailed verification token); the clock route also needs CLOCK_MODE=controlled
    DATABASE_URL: ctx.databaseUrl,
    REDIS_URL: opts.redisUrl ?? ctx.redisUrl,
    REDIS_KEY_PREFIX: opts.redisPrefix ?? ctx.redisPrefix,
    PORT: '0',
    INTERNAL_PORT: '0',
    INSTANCE_ID: `api-${i}`,
    ARGON2_MEMORY_KIB: '4096',
    PG_POOL_MAX: '8',
    TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
    LEASE_POLL_MS: '200',
    FORWARD_TIMEOUT_MS: '600',
    ...opts.env,
  });

  const procs: ChildProcess[] = [];
  const make = async (i: number): Promise<ApiProcess> => {
    let current = await spawnApi(i, envFor(i));
    procs[i] = current.child;
    let url = `http://127.0.0.1:${current.http}`;
    let internal = current.internal;
    const self: ApiProcess = {
      index: i,
      instanceId: `api-${i}`,
      get baseUrl() { return url; },
      get internalAddr() { return internal; },
      pid: () => current.child.pid ?? 0,
      stop: () => void current.child.kill('SIGSTOP'),
      cont: () => void current.child.kill('SIGCONT'),
      kill: () =>
        new Promise<void>((resolve) => {
          if (current.child.exitCode !== null || current.child.signalCode !== null) return resolve();
          current.child.once('exit', () => resolve());
          current.child.kill('SIGKILL');
        }),
      alive: () => current.child.exitCode === null && current.child.signalCode === null,
      logs: () => current.logs(),
      restart: async () => {
        await self.kill();
        current = await spawnApi(i, envFor(i));
        procs[i] = current.child;
        url = `http://127.0.0.1:${current.http}`;
        internal = current.internal;
      },
    };
    return self;
  };

  const apis = await Promise.all(Array.from({ length: opts.apis }, (_, i) => make(i)));
  const pg = (await import('pg')).default;
  const pool = new pg.Pool({ connectionString: ctx.databaseUrl, max: 2 });

  return {
    apis,
    api: (i) => apis[i] as ApiProcess,
    ownerOf: async (docId) => {
      const r = await pool.query<{ holder: string | null; expires_at: Date }>('SELECT holder, expires_at FROM doc_leases WHERE doc_id = $1', [docId]);
      const holder = r.rows[0]?.holder;
      return holder ? apis.find((a) => holder.startsWith(`${a.instanceId}#`)) : undefined;
    },
    close: async () => {
      for (const a of apis) {
        const errors = a.logs().split('\n').filter((l) => /ERROR|Unhandled|FATAL/.test(l));
        if (errors.length > 0) process.stderr.write(`[${a.instanceId}] server errors during the test:\n${errors.slice(-8).join('\n')}\n`);
      }
      for (const a of apis) a.cont(); // a frozen process cannot exit
      await Promise.all(apis.map((a) => a.kill()));
      await pool.end();
    },
  };
};
