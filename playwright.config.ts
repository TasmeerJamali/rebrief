import { defineConfig } from '@playwright/test';
import fs from 'node:fs';

function resolvePortableChromeExecutable(): string | undefined {
  const envOverride = process.env.CHROME_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if (envOverride && fs.existsSync(envOverride)) {
    return envOverride;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];

  return candidates.find((p) => fs.existsSync(p));
}

const resolvedChrome = resolvePortableChromeExecutable();

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4179',
    trace: 'retain-on-failure',
    ...(resolvedChrome
      ? { launchOptions: { executablePath: resolvedChrome } }
      : { channel: 'chrome' }),
  },
  webServer: {
    // Always build a fresh dist before serving it, so these tests never run against a stale bundle.
    command: 'npm run build && npm run preview',
    url: 'http://127.0.0.1:4179',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
