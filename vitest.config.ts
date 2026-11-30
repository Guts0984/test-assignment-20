import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

import { defineConfig } from 'vitest/config';

const globalSetup = ['./packages/testkit/src/global-setup.ts'];

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: { '@': new URL('./apps/web/src', import.meta.url).pathname } },
        test: {
          name: 'unit',
          include: ['**/src/**/*.spec.ts'],
          exclude: ['**/node_modules/**'],
        },
      },
      {
        test: {
          name: 'int',
          include: ['**/test/int/**/*.int.spec.ts'],
          exclude: ['**/node_modules/**'],
          globalSetup,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: 'adv',
          include: ['**/test/adv/**/*.adv.spec.ts'],
          exclude: ['**/node_modules/**'],
          globalSetup,
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
