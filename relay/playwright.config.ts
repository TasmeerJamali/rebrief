import { defineConfig } from '@playwright/test';
const baseURL = process.env.PLANNER_ORIGIN || 'http://127.0.0.1:4281';
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 55000,
  expect: { timeout: 9500 },
  workers: 1,
  outputDir: '../test-results/relay',
  reporter: 'list',
  use: { baseURL, channel: 'chrome', viewport: { width: 1440, height: 960 }, acceptDownloads: true },
  webServer: process.env.PLANNER_ORIGIN
    ? undefined
    : {
        command: 'node scripts/serve-relay.mjs',
        cwd: '..',
        url: baseURL,
        reuseExistingServer: true,
      },
});
