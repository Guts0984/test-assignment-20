import { defineConfig, devices } from '@playwright/test';

// The tests run against a running compose stack (see docker-compose.test.yml); nothing is started here.
// They stop and pause parts of that one stack (nginx outage, paused api copies), so they run one at a time: a deviation
// from the e2e skill's parallel default, logged in the README.
export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE ?? 'http://localhost:8080',
    actionTimeout: 5_000,
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: devices['Desktop Chrome'] },
  ],
});
