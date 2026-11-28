import { expect, test, type Page } from '@playwright/test';
import { openReviewedSample, removePromptApi, reviewRow, waitForAppReady, waitUntilSaved } from './support';

/**
 * No model is involved in this file. It opens the same project in two tabs and checks that work
 * saved in one tab cannot be undone by a tab that still holds an older copy.
 */

async function deleteSourceD(page: Page): Promise<void> {
  await page.getByTestId('nav-sources-btn').click();
  await page.locator('[data-testid^="source-row-"]').nth(3).click();
  await page.getByTestId('source-more-actions-btn').click();
  await page.locator('[data-testid^="delete-source-btn-"]').click();
  await page.getByTestId('confirm-delete-source-btn').click();
  await expect(page.getByTestId('delete-source-dialog')).toHaveCount(0);
  await waitUntilSaved(page);
}

test('two tabs: a change saved in one tab shows up in the other, and later changes build on it', async ({
  context,
  page,
}) => {
  await removePromptApi(page);
  await openReviewedSample(page);
  await waitUntilSaved(page);

  const second = await context.newPage();
  await removePromptApi(second);
  await second.goto('/');
  await waitForAppReady(second);
  await second.getByTestId('nav-workspace-btn').click();
  await expect(second.getByTestId('review-tab-current')).toContainText('6');

  // Tab 1 deletes source D. Its two tasks lose their evidence.
  await deleteSourceD(page);

  // Tab 2 shows the same, without a reload.
  await expect(second.getByTestId('review-tab-needs-review')).toContainText('3');
  await second.getByTestId('review-tab-needs-review').click();
  await expect(second.getByTestId('needs-review-changed-group')).toContainText('Source deleted (2)');

  // Tab 2 makes a change of its own. It builds on tab 1's work instead of undoing it.
  await reviewRow(second, 'Maybe go back to Android first').click();
  await second.locator('[data-testid^="reject-record-btn-"]').click();
  await waitUntilSaved(second);

  await expect(page.getByTestId('nav-needs-review-count')).toHaveText('2');
  await page.reload();
  await page.getByTestId('nav-workspace-btn').click();
  await expect(page.getByTestId('needs-review-changed-group')).toContainText('Source deleted (2)');
  await page.getByTestId('review-tab-history').click();
  await expect(reviewRow(page, 'Maybe go back to Android first')).toContainText('Rejected');
});

test('two tabs: a tab holding an older copy cannot bring back what the other tab changed', async ({
  context,
  page,
}) => {
  await removePromptApi(page);
  await openReviewedSample(page);
  await waitUntilSaved(page);

  // The second tab cannot hear announcements from the first, so its copy goes out of date.
  const stale = await context.newPage();
  await removePromptApi(stale);
  await stale.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', { value: undefined, configurable: true });
  });
  await stale.goto('/');
  await waitForAppReady(stale);
  await stale.getByTestId('nav-workspace-btn').click();
  await stale.getByTestId('review-tab-current').click();
  await reviewRow(stale, 'Test end-to-end export and offline reload.').click();

  await deleteSourceD(page);

  // On its old copy the stale tab still shows the task as confirmed, and the user marks it done.
  const inspector = stale.getByTestId('evidence-inspector');
  await expect(inspector).toContainText('Confirmed');
  await inspector.getByTestId('task-status-btn-user_confirmed_complete').click();

  // The change is refused, the reason is given, and the tab now shows the stored version.
  await expect(stale.getByTestId('storage-error-banner')).toContainText(
    'This project was changed in another tab or window.',
  );
  await stale.getByTestId('review-tab-needs-review').click();
  await expect(stale.getByTestId('needs-review-changed-group')).toContainText('Source deleted (2)');

  // What is stored is the first tab's work: source deleted, both tasks waiting, nothing marked done.
  await page.reload();
  await page.getByTestId('nav-workspace-btn').click();
  const changed = page.getByTestId('needs-review-changed-group');
  await expect(changed).toContainText('Source deleted (2)');
  await reviewRow(page, 'Test end-to-end export and offline reload.').click();
  await expect(page.getByTestId('evidence-inspector')).not.toContainText('Marked done by');
  await expect(
    page.getByTestId('evidence-inspector').getByTestId('task-status-btn-open'),
  ).toHaveAttribute('aria-checked', 'true');
});
