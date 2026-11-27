import { defineConfig } from '@playwright/test';

const chromeExe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4179',
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: process.env.CHROME_EXECUTABLE_PATH || chromeExe,
    },
  },
  webServer: {
    command: 'npm run preview',
    url: 'http://127.0.0.1:4179',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
