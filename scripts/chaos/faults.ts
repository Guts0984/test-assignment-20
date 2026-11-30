import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Fault } from './schedule';

const run = promisify(execFile);
const compose = async (project: string, ...args: string[]): Promise<string> => (await run('docker', ['compose', '-p', project, ...args], { timeout: 60_000 })).stdout.trim();

type State = { readonly Running: boolean; readonly Paused: boolean; readonly StartedAt: string };
const stateOf = async (project: string, service: string): Promise<State> => {
  const id = await compose(project, 'ps', '-a', '-q', service);
  return JSON.parse((await run('docker', ['inspect', '--format', '{{json .State}}', id])).stdout) as State;
};

const reach = async (what: string, ok: () => Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 15_000; Date.now() < end; ) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no effect: ${what}`);
};

/** Applies one fault and proves it took effect; throws otherwise. */
export const applyFault = async (project: string, f: Fault): Promise<void> => {
  const redis = (...args: string[]): Promise<string> => compose(project, 'exec', '-T', 'redis', 'redis-cli', ...args);
  switch (f.kind) {
    case 'kill -9':
      await compose(project, 'kill', '-s', 'KILL', f.service);
      return reach(`${f.service} is dead`, async () => !(await stateOf(project, f.service)).Running);
    case 'pause':
      await compose(project, 'pause', f.service);
      return reach(`${f.service} is frozen`, async () => (await stateOf(project, f.service)).Paused);
    case 'restart worker': {
      const before = (await stateOf(project, f.service)).StartedAt;
      await compose(project, 'restart', f.service);
      return reach('the worker is a new process', async () => {
        const s = await stateOf(project, f.service);
        return s.Running && s.StartedAt !== before;
      });
    }
    case 'redis FLUSHALL':
      await redis('SET', 'chaos-marker', '1');
      await redis('FLUSHALL');
      return reach('Redis was wiped', async () => (await redis('EXISTS', 'chaos-marker')) === '0');
  }
};

export const healFault = async (project: string, f: Fault): Promise<void> => {
  if (f.kind === 'kill -9') await compose(project, 'start', f.service);
  if (f.kind === 'pause') await compose(project, 'unpause', f.service);
  await reach(`${f.service} runs again`, async () => {
    const s = await stateOf(project, f.service);
    return s.Running && !s.Paused;
  });
};

/** Whatever a fault left behind, every service runs again. */
export const healAll = async (project: string): Promise<void> => {
  for (const s of ['api1', 'api2', 'api3', 'worker', 'redis']) {
    if ((await stateOf(project, s)).Paused) await compose(project, 'unpause', s);
  }
  await compose(project, 'start', 'api1', 'api2', 'api3', 'worker', 'redis');
};
