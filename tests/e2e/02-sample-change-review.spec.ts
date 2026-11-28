import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { openReviewedSample, removePromptApi, reviewRow, waitUntilSaved, watchExternalRequests } from './support';

/**
 * No model is involved in this file. It uses the fictional sample project and its pre-written
 * review (typed by hand, labelled as such in the interface) to exercise the change-review
 * promise: a newer note never silently replaces an approved decision, a changed or deleted
 * source sends its items back to review, and a handoff the project has moved past is never
 * shown or exported as current.
 */

const CHROME_DECISION = 'Prioritize a desktop Chrome web app for v0.1';
const BRAINSTORM = 'Maybe go back to Android first if there is spare time before the demo.';
const ROLLOUT = 'First milestone: a supervisor pilot across four districts.';
const CONSTRAINT = 'Raw field notes stay on the device and are analyzed on-device only.';

test('sample project, no model: a newer brainstorm does not override an approved decision; replacing and deleting sources sends items back to review and marks the handoff stale', async ({
  context,
  page,
}) => {
  const external = watchExternalRequests(context);
  await removePromptApi(page);
  await openReviewedSample(page);

  await expect(page.getByTestId('sample-workspace-badge')).toContainText('fictional');
  await expect(page.getByTestId('review-tab-needs-review')).toContainText('1');
  await expect(page.getByTestId('review-tab-current')).toContainText('6');
  await expect(page.getByTestId('review-tab-history')).toContainText('1');

  // The brainstorm is dated after the approved decision, yet it is only a suggestion.
  const brainstormRow = reviewRow(page, BRAINSTORM);
  await expect(brainstormRow).toContainText('Suggested');
  await page.getByTestId('review-tab-current').click();
  await expect(reviewRow(page, CHROME_DECISION)).toContainText('Confirmed');
  await expect(reviewRow(page, BRAINSTORM)).toHaveCount(0);

  // Evidence for the approved decision: the exact stored sentence, highlighted.
  await reviewRow(page, CHROME_DECISION).click();
  const inspector = page.getByTestId('evidence-inspector');
  await expect(inspector.getByTestId('evidence-mark')).toHaveText(
    'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
  );
  await expect(inspector.getByTestId('evidence-quote-status')).toContainText('Quote found');
  await expect(inspector).toContainText('Pre-written sample item (not model output)');

  // A task the notes call finished is "Reported complete", which is not the same as confirmed.
  await reviewRow(page, 'Finish the export panel').click();
  await expect(inspector.getByTestId('task-status-btn-reported_complete')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(inspector.getByTestId('task-status-btn-user_confirmed_complete')).toHaveAttribute(
    'aria-checked',
    'false',
  );

  // Compare the brainstorm with the approved decision and keep the approved one.
  await page.getByTestId('review-tab-needs-review').click();
  await brainstormRow.click();
  await inspector.getByTestId('compare-with-another-btn').click();
  const comparison = page.getByTestId('conflict-comparison-view');
  await expect(comparison).toContainText(BRAINSTORM);
  await expect(comparison).toContainText(CHROME_DECISION);
  await expect(comparison.getByTestId('apply-comparison-decision-btn')).toBeDisabled();
  await comparison.getByTestId('choose-current-right').check();
  // A suggestion that was never confirmed cannot be "superseded"; it can stay open or be rejected.
  await expect(comparison.getByTestId('other-outcome-supersede')).toBeDisabled();
  await comparison.getByTestId('other-outcome-open-question').check();
  await expect(comparison.getByTestId('comparison-outcome-text')).toContainText(
    'carried forward as an open question, not as a decision',
  );
  await comparison.getByTestId('apply-comparison-decision-btn').click();
  await expect(page.getByTestId('global-status-banner')).toContainText('Kept the current decision.');
  await expect(page.getByTestId('review-tab-needs-review')).toContainText('0');

  // Save the handoff: the brainstorm appears as an open question, never as a decision.
  await page.getByTestId('nav-handoff-btn').click();
  await page.getByTestId('create-handoff-snapshot-btn').click();
  const status = page.getByTestId('active-snapshot-status');
  await expect(status).toHaveAttribute('data-freshness', 'current');
  await expect(page.getByTestId('handoff-decisions')).toContainText(CHROME_DECISION);
  await expect(page.getByTestId('handoff-decisions')).toContainText(ROLLOUT);
  await expect(page.getByTestId('handoff-decisions')).not.toContainText('Maybe go back to Android');
  await expect(page.getByTestId('handoff-unresolved')).toContainText(BRAINSTORM);
  await expect(page.getByTestId('handoff-superseded')).toContainText(
    'Build an Android-first native client in Kotlin',
  );
  await waitUntilSaved(page);

  // Source D carries a passage labelled private, and the reader says what that means.
  await page.getByTestId('nav-sources-btn').click();
  await page.locator('[data-testid^="source-row-"]').nth(3).click();
  await expect(page.getByTestId('private-passage-note')).toBeVisible();

  // Replace source B with its second revision.
  await page.locator('[data-testid^="source-row-"]').nth(1).click();
  await expect(page.getByTestId('private-passage-note')).toHaveCount(0);
  await page.getByTestId('source-more-actions-btn').click();
  await page.locator('[data-testid^="replace-source-btn-"]').click();
  await expect(page.getByTestId('import-notes-dialog')).toContainText(
    '3 items that cite this source will need your review',
  );
  await page.getByTestId('load-sample-rev2-btn').click();
  await page.getByTestId('submit-source-btn').click();

  // The app routes to Review and lists exactly the three items that cited source B.
  const changed = page.getByTestId('needs-review-changed-group');
  await expect(changed).toContainText('Source changed (3)');
  await expect(page.getByTestId('global-status-banner')).toContainText(
    'Saved revision 2. 3 items that cite this source now need review.',
  );
  await expect(page.getByTestId('nav-handoff-stale')).toHaveText('Stale');
  await expect(changed.locator('[data-testid^="review-row-"]')).toHaveCount(3);

  // The saved handoff is stale now, on screen and in what is exported.
  await page.getByTestId('nav-handoff-btn').click();
  await expect(status).toHaveAttribute('data-freshness', 'needs_review');
  await expect(status).toContainText('Stale - needs review.');
  await expect(page.getByTestId('view-summary')).toHaveText('Stale - needs review');
  await expect(page.getByTestId('stale-reasons-list')).toContainText(
    'B - Decision record 04: approved platform change',
  );
  await page.getByTestId('handoff-download-menu-btn').click();
  const [staleDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-markdown-btn').click(),
  ]);
  const staleMarkdown = fs.readFileSync((await staleDownload.path())!, 'utf8');
  expect(staleMarkdown).toContain('- Status: **Stale - needs review**');
  expect(staleMarkdown).toContain('What changed since this handoff');
  expect(staleMarkdown).not.toContain('- Status: **Current**');

  // Change review. The platform decision still stands word for word: reaffirm it.
  await page.getByTestId('stale-route-to-review-btn').click();
  await reviewRow(page, CHROME_DECISION).click();
  await expect(inspector.getByTestId('replaced-source-callout')).toContainText(
    'The source changed: revision 1 to revision 2.',
  );
  await expect(inspector.getByTestId('replaced-source-callout')).toContainText(
    'still in revision 2, word for word',
  );
  await inspector.locator('[data-testid^="reaffirm-record-btn-"]').click();
  await expect(changed).toContainText('Source changed (2)');

  // The rollout target's sentence is gone from revision 2, so it cannot simply be reaffirmed.
  await reviewRow(page, ROLLOUT).click();
  await expect(inspector.getByTestId('replaced-source-callout')).toContainText(
    'no longer in revision 2',
  );
  await expect(inspector.locator('[data-testid^="reaffirm-record-btn-"]')).toHaveCount(0);
  await inspector.locator('[data-testid^="revise-record-btn-"]').click();
  await inspector
    .locator('[data-testid^="edit-statement-input-"]')
    .fill('First milestone: a single-station internal demo for shift leads.');
  await inspector
    .locator('[data-testid^="edit-quotation-input-"]')
    .fill(
      'The first milestone is a single-station internal demo for shift leads, not the four-district pilot.',
    );
  await inspector.locator('[data-testid^="save-edit-accept-btn-"]').click();
  await expect(changed).toContainText('Source changed (1)');

  await reviewRow(page, CONSTRAINT).click();
  await inspector.locator('[data-testid^="reaffirm-record-btn-"]').click();
  await expect(page.getByTestId('review-empty-queue')).toBeVisible();

  // A new handoff is current again and carries the revised milestone.
  await page.getByTestId('nav-handoff-btn').click();
  await page.getByTestId('create-handoff-snapshot-btn').click();
  await expect(status).toHaveAttribute('data-freshness', 'current');
  await expect(page.getByTestId('handoff-decisions')).toContainText(
    'single-station internal demo for shift leads',
  );
  await expect(page.getByTestId('handoff-decisions')).not.toContainText('four districts');
  await waitUntilSaved(page);

  // Looking at the older handoff: it is stale, and the top bar says so too. The words "Current"
  // belong only to the handoff that is current.
  await expect(page.getByTestId('view-summary')).toHaveText('Current');
  await page.getByTestId('snapshot-history-select').selectOption({ index: 1 });
  await expect(status).toHaveAttribute('data-freshness', 'needs_review');
  await expect(page.getByTestId('view-summary')).toHaveText('Stale - needs review');
  await expect(page.getByTestId('handoff-decisions')).toContainText('four districts');
  await page.getByTestId('snapshot-history-select').selectOption({ index: 0 });
  await expect(status).toHaveAttribute('data-freshness', 'current');
  await expect(page.getByTestId('view-summary')).toHaveText('Current');

  // Delete source D. Its two tasks lose their evidence and cannot be confirmed as they are.
  await page.getByTestId('nav-sources-btn').click();
  await page.locator('[data-testid^="source-row-"]').nth(3).click();
  await page.getByTestId('source-more-actions-btn').click();
  await page.locator('[data-testid^="delete-source-btn-"]').click();
  await expect(page.getByTestId('delete-source-dialog')).toContainText(
    '2 items that cite it move to Needs review',
  );
  await page.getByTestId('confirm-delete-source-btn').click();
  await expect(page.getByTestId('delete-source-dialog')).toHaveCount(0);

  await page.getByTestId('nav-workspace-btn').click();
  await expect(changed).toContainText('Source deleted (2)');
  await reviewRow(page, 'Finish the export panel').click();
  await expect(inspector.getByTestId('deleted-source-callout')).toContainText(
    'The source behind this item was deleted.',
  );
  await expect(inspector.locator('[data-testid^="confirm-record-btn-"]')).toHaveCount(0);
  await expect(inspector.locator('[data-testid^="reaffirm-record-btn-"]')).toHaveCount(0);
  await expect(inspector.locator('[data-testid^="edit-record-btn-"]')).toHaveCount(0);
  await expect(inspector.getByTestId('inspector-rebind-source-btn')).toBeEnabled();

  // Keyboard shortcut "C" (confirm) does nothing for an item whose source is gone.
  await reviewRow(page, 'Finish the export panel').focus();
  await page.keyboard.press('c');
  await expect(changed).toContainText('Source deleted (2)');

  // Everything survives a reload: the queue, the deleted-source state and the stale handoff.
  await waitUntilSaved(page);
  await page.reload();
  await page.getByTestId('nav-workspace-btn').click();
  await expect(page.getByTestId('needs-review-changed-group')).toContainText('Source deleted (2)');
  await page.getByTestId('nav-handoff-btn').click();
  await expect(page.getByTestId('active-snapshot-status')).toHaveAttribute(
    'data-freshness',
    'needs_review',
  );
  await expect(page.getByTestId('stale-reasons-list')).toContainText('was deleted');
  // The stale handoff still shows what was saved, including the tasks whose source is now gone.
  await expect(page.getByTestId('handoff-open-work')).toContainText(
    'Test end-to-end export and offline reload.',
  );

  expect(external.map((r) => r.url)).toEqual([]);
});
