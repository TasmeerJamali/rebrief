import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const vault = process.env.SOURCE_ORIGIN || 'http://127.0.0.1:4282';
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const status = (p: Page, name: string) =>
  expect(p.getByRole('heading', { name, exact: true })).toBeVisible();
const shots = process.env.RELAY_SHOTS;
const capture = async (p: Page, name: string) => {
  if (shots) await p.screenshot({ path: shots + '/' + name + '.png', animations: 'disabled' });
};
async function open(p: Page) {
  const pop = p.waitForEvent('popup');
  await p.getByRole('button', { name: /Check with Rebrief|Check again/ }).click();
  const q = await pop;
  await q.waitForLoadState('domcontentloaded');
  expect(new URL(q.url()).origin).toBe(vault);
  await expect(q.locator('h1')).toBeVisible();
  return q;
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => console.error('Browser error:', error.message.slice(0, 210)));
  page.on('console', (msg) => {
    if (msg.type() === 'error')
      console.error(
        msg.location().url.split('?')[0]?.slice(0, 105),
        msg.location().lineNumber,
        msg.text().slice(0, 100),
      );
  });
  await page.goto('/');
  await status(page, 'Check a handoff');
});
test('replace the outdated plan, recheck export, invalidate a previously shared approval', async ({
  page,
}) => {
  await expect(page.locator('#ns-input')).toBeVisible();
  await capture(page, 'planner');
  const q = await open(page);
  await expect(button(q, 'Share one decision')).toBeVisible();
  await capture(q, 'source');
  await button(q, 'Share one decision').click();
  await status(page, 'Wording differs');
  await expect(page.getByTestId('guidance')).toContainText('Compare the wording');
  await expect(button(page, 'Copy checked handoff')).toHaveCount(0);
  await capture(page, 'hold');
  await button(page, 'Use approved line').click();
  await status(page, 'Exact match');
  await expect(page.getByTestId('guidance')).toContainText('Copy the dated decision');
  await capture(page, 'verified');
  const file = page.waitForEvent('download');
  await button(page, 'Download Markdown').click();
  const receipt = await readFile(await (await file).path(), 'utf8');
  expect(receipt).toContain('Prioritize a desktop Chrome');
  expect(receipt).not.toContain('Crew supervisors');
  expect(receipt).toContain('Source revision 1');
  await button(q, 'Simulate source change').click();
  await status(page, 'Source changed');
  await expect(button(page, 'Download Markdown')).toHaveCount(0);
  await expect(page.locator('.result')).not.toContainText('desktop review-only');
  await capture(page, 'stale');
  await q.close();
  const stale = await open(page);
  await button(stale, 'Send status only').click();
  await status(page, 'Source changed');
  await stale.close();
});
test('private draft, approval, tool privacy and closed source', async ({ page, context }) => {
  const marker = 'LOCAL_NOTE_MUST_STAY_PRIVATE_462';
  const approved = 'Move ledger reads to the EU region before migration.';
  const sent: string[] = [];
  context.on('request', (r) => sent.push(r.url() + (r.postData() || '')));
  await button(page, 'My handoff').click();
  await page.locator('#claim').fill(approved);
  const q = await open(page);
  await q.locator('#source').fill(marker + '\n' + approved);
  await q.locator('#line').selectOption({ label: approved });
  await button(q, 'Approve line').click();
  await button(q, 'Share one decision').click();
  await status(page, 'Exact match');
  expect(await page.evaluate(() => window.rebriefStatus?.())).toEqual({ status: 'verified' });
  expect(await page.locator('body').innerText()).not.toContain(marker);
  expect(sent.join(' ')).not.toContain(marker);
  expect(sent.join(' ')).not.toContain('Move ledger reads');
  await q.close();
  await status(page, 'Check expired');
  await expect(button(page, 'Copy checked handoff')).toHaveCount(0);
  const reopened = await open(page);
  await expect(reopened.locator('blockquote')).toHaveText(approved);
  await button(reopened, 'Decline').click();
  await status(page, 'Sharing declined');
});
test('deny and forged response do not grant an export', async ({ page }) => {
  const q = await open(page);
  await page.evaluate(() =>
    window.postMessage(
      {
        protocol: 'rebrief.verify.v1',
        type: 'share',
        result: { state: 'current', decision: 'invented', revision: 1 },
      },
      location.origin,
    ),
  );
  await status(page, 'Waiting for approval');
  await button(q, 'Decline').click();
  await status(page, 'Sharing declined');
  await expect(button(page, 'Download Markdown')).toHaveCount(0);
});
test('narrow view is usable and does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 820 });
  await expect(page.locator('#ns-input')).toBeVisible();
  await capture(page, 'phone');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
test('a missing source cannot verify, no private draft appears at the peer', async ({ page }) => {
  await button(page, 'My handoff').click();
  await page.locator('#claim').fill('Confidential roadmap from Tuesday');
  const q = await open(page);
  expect(await q.locator('body').innerText()).not.toContain('Confidential');
  await button(q, 'Report unavailable').click();
  await status(page, 'Unable to verify');
});

test('watch a real browser file, invalidate on disk edit, never persist the file as a pasted source', async ({
  page,
  context,
}) => {
  // Supply a real FileSystemFileHandle from the browser's private file system
  // in place of the native file picker. All reads and edits go through Chrome.
  await context.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', {
      value: async () => {
        const dir = await navigator.storage.getDirectory();
        const file = await dir.getFileHandle('decision.md', { create: true });
        const stream = await file.createWritable();
        await stream.write('Private cost estimate 45678\nRetain records for 7 days.');
        await stream.close();
        return [file];
      },
    });
  });
  await button(page, 'My handoff').click();
  await page.locator('#claim').fill('Retain records for 7 days.');
  const q = await open(page);
  await button(q, 'Watch local file').click();
  await q.locator('#line').selectOption({ label: 'Retain records for 7 days.' });
  await button(q, 'Approve line').click();
  await button(q, 'Share one decision').click();
  await status(page, 'Exact match');
  await q.evaluate(async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle('decision.md');
    const stream = await file.createWritable();
    await stream.write('Retain records for 1 day.');
    await stream.close();
  });
  await status(page, 'Source changed');
  await expect(button(page, 'Copy checked handoff')).toHaveCount(0);
  expect(await page.locator('body').innerText()).not.toContain('45678');
  await q.close();
  const clean = await open(page);
  await expect(clean.locator('#source')).toHaveValue('');
});

test('an edit in another source tab withdraws an existing approval', async ({ page, context }) => {
  const q = await open(page);
  await button(q, 'Share one decision').click();
  await button(page, 'Use approved line').click();
  await status(page, 'Exact match');
  const other = await context.newPage();
  await other.goto(vault + '/review.html#sample');
  await button(other, 'Simulate source change').click();
  await status(page, 'Source changed');
  await expect(button(page, 'Download Markdown')).toHaveCount(0);
});

test('JSON claims require a valid original snapshot and a new live check', async ({ page }) => {
  const { approve } = await import('./ledger');
  const { formatHandoffManifestJson } = await import('../src/domain/handoff');
  const book = await approve('Keep the audit log.', 'Keep the audit log.', 'personal');
  const json = formatHandoffManifestJson(book.snapshots[0]!);
  await button(page, 'My handoff').click();
  const set = (text: string) =>
    page
      .locator('input[type=file]')
      .setInputFiles({ name: 'export.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await set(json.replace('Keep the audit log.', 'Drop the audit log.'));
  await expect(page.getByText(/intact v3/)).toBeVisible();
  await set(json);
  await expect(page.locator('#claim')).toHaveValue('Keep the audit log.');
  await status(page, 'Awaiting a check');
  await expect(button(page, 'Download Markdown')).toHaveCount(0);
});
