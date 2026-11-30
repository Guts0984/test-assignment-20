import { z } from 'zod';
import { parseWorkerEnv, type WorkerEnv } from './env.schema';

const load = (): WorkerEnv => {
  const parsed = parseWorkerEnv(process.env);
  if (!parsed.success) {
    process.stderr.write(`Invalid worker environment:\n${z.prettifyError(parsed.error)}\n`);
    process.exit(1);
  }
  return Object.freeze(parsed.data);
};

export const env: WorkerEnv = load();
