import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type Fault = { readonly name: string; readonly apply: () => Promise<void>; readonly heal: () => Promise<void> };

const compose = (project: string, ...args: string[]): Promise<unknown> => run('docker', ['compose', '-p', project, ...args], { timeout: 60_000 });

/** The faults the assignment lists: kill -9 and docker pause of api copies, a worker restart, and wiping Redis. */
export const faultsFor = (project: string): readonly Fault[] => {
  const apis = ['api1', 'api2', 'api3'];
  const perApi = apis.flatMap((svc): Fault[] => [
    { name: `kill -9 ${svc}`, apply: () => compose(project, 'kill', '-s', 'KILL', svc).then(() => undefined), heal: () => compose(project, 'start', svc).then(() => undefined) },
    { name: `pause ${svc}`, apply: () => compose(project, 'pause', svc).then(() => undefined), heal: () => compose(project, 'unpause', svc).then(() => undefined) },
  ]);
  return [
    ...perApi,
    { name: 'restart worker', apply: () => compose(project, 'restart', 'worker').then(() => undefined), heal: async () => undefined },
    { name: 'redis FLUSHALL', apply: () => compose(project, 'exec', '-T', 'redis', 'redis-cli', 'FLUSHALL').then(() => undefined), heal: async () => undefined },
  ];
};

/** Brings everything back: used between faults and at the end, whatever state a fault left behind. */
export const healAll = async (project: string): Promise<void> => {
  await Promise.all(['api1', 'api2', 'api3'].map((s) => compose(project, 'unpause', s).catch(() => undefined)));
  await compose(project, 'start', 'api1', 'api2', 'api3', 'worker', 'redis').catch(() => undefined);
};
