import { existsSync } from 'node:fs';

/** Loads `.env` from the repo root into process.env (Node built-in); real env wins. */
export const loadRootEnv = (): void => {
  if (existsSync('.env')) process.loadEnvFile('.env');
};
