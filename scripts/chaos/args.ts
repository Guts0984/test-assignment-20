export type ChaosArgs = { readonly seed: number; readonly durationSec: number; readonly clients: number; readonly base: string; readonly project: string; readonly databaseUrl: string };

/** `pnpm chaos --seed 7 --duration 120 --clients 8`. The same seed replays the same sequence of actions and faults. */
export const parseArgs = (argv: readonly string[], env: Readonly<Record<string, string | undefined>>): ChaosArgs => {
  const get = (name: string, fallback: string): string => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? (argv[i + 1] as string) : fallback;
  };
  const num = (name: string, fallback: number): number => {
    const n = Number(get(name, String(fallback)));
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} must be a positive number`);
    return n;
  };
  return {
    seed: num('seed', 1),
    durationSec: num('duration', 120),
    clients: num('clients', 8),
    base: get('base', `http://localhost:${env.HTTP_PORT ?? '8080'}`),
    project: get('project', env.E2E_PROJECT ?? 'docs'),
    databaseUrl: env.DATABASE_URL ?? 'postgres://app:app-local-password@localhost:5432/app',
  };
};
