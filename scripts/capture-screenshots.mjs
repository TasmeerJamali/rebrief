// Captures representative states of the running app at several viewport sizes.
//
// Usage: node scripts/capture-screenshots.mjs [baseUrl] [outDir]
// The app must already be running (npm run dev, or npm run build && npm run preview).
// Each viewport starts from an empty browser profile and uses only the synthetic sample project.
// The browser launched here has no usable on-device model, so these screenshots show the
// manual-review path. Nothing in them is produced by a model.

import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const baseUrl = process.argv[2] ?? 'http://127.0.0.1:5179';
const outRoot = process.argv[3] ?? 'evidence/screenshots/after';

const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '390x844', width: 390, height: 844 },
];

function resolveChrome() {
  const override = process.env.CHROME_EXECUTABLE_PATH || process.env.CHROME_PATH;
  if (override && fs.existsSync(override)) return override;
  const candidates =
    process.platform === 'win32'
      ? ['C:/Program Files/Google/Chrome/Application/chrome.exe']
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  return candidates.find((p) => fs.existsSync(p));
}

async function run() {
  const executablePath = resolveChrome();
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  const problems = [];

  for (const vp of VIEWPORTS) {
    const dir = path.join(outRoot, vp.name);
    fs.mkdirSync(dir, { recursive: true });
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await context.newPage();
    const compact = vp.width <= 1179;
    const phone = vp.width <= 900;
    let step = 0;

    const shot = async (name) => {
      step += 1;
      await page.waitForTimeout(250);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      if (overflow > 1) {
        problems.push(`${vp.name} ${name}: page overflows horizontally by ${overflow}px`);
      }
      await page.screenshot({
        path: path.join(dir, `${String(step).padStart(2, '0')}-${name}.png`),
      });
    };
    const nav = async (testId) => {
      if (phone) await page.getByTestId('mobile-menu-trigger').click();
      await page.getByTestId(testId).click();
    };
    const closeDrawerIfCompact = async () => {
      if (compact) await page.getByRole('button', { name: 'Close evidence' }).click();
    };

    await page.goto(baseUrl);
    await page.getByTestId('welcome-empty-state').waitFor();
    await shot('empty-project');

    await page.getByTestId('welcome-load-sample-btn').click();
    await page.getByTestId('sources-screen').waitFor();
    await shot('sources');

    await nav('nav-workspace-btn');
    await page.getByTestId('review-empty-start').waitFor();
    await shot('review-nothing-yet');

    await page.getByTestId('load-prewritten-review-btn').click();
    await page.locator('[data-testid^="review-row-"]').first().waitFor();
    await shot('review-populated');

    await page.locator('[data-testid^="review-row-"]').first().click();
    await page.getByTestId('evidence-inspector').waitFor();
    await shot('evidence-inspection');

    await page.getByTestId('compare-with-another-btn').click();
    await page.getByTestId('conflict-comparison-view').waitFor();
    await shot('comparison');
    await page.getByTestId('choose-current-right').check();
    await page.getByTestId('other-outcome-open-question').check();
    await shot('comparison-decision-chosen');
    await page.getByTestId('apply-comparison-decision-btn').click();
    await page.getByTestId('review-screen').waitFor();
    await shot('review-current-after-decision');

    await nav('nav-handoff-btn');
    await page.getByTestId('handoff-screen').waitFor();
    await shot('handoff-draft');
    await page.getByTestId('create-handoff-snapshot-btn').click();
    await page
      .locator('[data-testid="active-snapshot-status"][data-freshness="current"]')
      .waitFor();
    await shot('handoff-current');
    await page.getByTestId('handoff-view-markdown-tab').click();
    await shot('handoff-markdown');
    await page.getByTestId('handoff-view-document-tab').click();

    await page.getByTestId('open-cloud-approval-gate-btn').click();
    await page.getByTestId('cloud-approval-gate').waitFor();
    await shot('cloud-approval-nothing-selected');
    await page.getByTestId('cloud-select-all-btn').click();
    await shot('cloud-approval-selected');
    await page.getByTestId('approve-packet-btn').click();
    await page.getByText('Content approved.').waitFor();
    await shot('cloud-approval-approved');
    await page.keyboard.press('Escape');

    await nav('nav-sources-btn');
    await page.locator('[data-testid^="source-row-"]').nth(1).click();
    await page.getByTestId('source-more-actions-btn').click();
    await page.locator('[data-testid^="replace-source-btn-"]').click();
    await page.getByTestId('load-sample-rev2-btn').click();
    await shot('replace-source-dialog');
    await page.getByTestId('submit-source-btn').click();
    await page.getByTestId('needs-review-changed-group').waitFor();
    await shot('review-source-changed');
    await page.locator('[data-testid^="review-row-"]').first().click();
    await page.getByTestId('replaced-source-callout').waitFor();
    await shot('changed-source-inspection');
    await closeDrawerIfCompact();

    await nav('nav-handoff-btn');
    await page
      .locator('[data-testid="active-snapshot-status"][data-freshness="needs_review"]')
      .waitFor();
    await shot('handoff-stale');

    await nav('nav-sources-btn');
    await page.locator('[data-testid^="source-row-"]').nth(3).click();
    await page.getByTestId('source-more-actions-btn').click();
    await page.locator('[data-testid^="delete-source-btn-"]').click();
    await shot('delete-source-dialog');
    await page.getByTestId('confirm-delete-source-btn').click();
    await nav('nav-workspace-btn');
    await page.locator('.row--deleted').first().click();
    await page.getByTestId('deleted-source-callout').waitFor();
    await shot('deleted-source-inspection');
    await closeDrawerIfCompact();

    await nav('nav-settings-btn');
    await page.getByTestId('settings-screen').waitFor();
    await shot('settings-this-device');
    await page.getByTestId('settings-tab-cloud').click();
    await shot('settings-cloud');
    await page.getByTestId('settings-tab-data').click();
    await shot('settings-local-data');
    await page.getByTestId('settings-tab-diagnostics').click();
    await shot('settings-diagnostics');

    await context.close();
    console.log(`captured ${step} states at ${vp.name}`);
  }

  await browser.close();
  if (problems.length > 0) {
    console.log(`LAYOUT PROBLEMS:\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('no page-level horizontal overflow at any captured state');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
