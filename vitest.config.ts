import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

import { defineConfig } from 'vitest/config';

const globalSetup = ['./packages/testkit/src/global-setup.ts'];

export default defineConfig({
  test: {
    projects: [
      {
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
          // every adversarial file starts its own multi-process stack: run them one at a time so timing tests stay honest
          fileParallelism: false,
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
