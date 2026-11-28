import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import {
  addItemByHand,
  addNotes,
  removePromptApi,
  reviewRow,
  waitUntilSaved,
  watchExternalRequests,
} from './support';

/**
 * No model of any kind is involved in this file. It proves that the review, comparison, handoff
 * and export journey works with ordinary pasted notes on a browser without on-device AI, and
 * that a first visit keeps working with the network switched off.
 */

const NOTE_ONE_TITLE = 'Tuesday architecture sync';
const NOTE_ONE = [
  'Confirmed decision: store session drafts in local IndexedDB first.',
  'Open task: validate keyboard focus return in dialogs.',
].join('\n');
const NOTE_TWO_TITLE = 'Thursday hallway chat';
const NOTE_TWO = 'Alternative proposal: switch storage to SQLite WASM before shipping v0.2.';

test('own pasted notes, no model: add notes, record items, compare and decide, save a handoff, then reload and export offline on the first visit', async ({
  context,
  page,
}) => {
  const external = watchExternalRequests(context);
  await removePromptApi(page);
  await page.goto('/');

  // First use: one short paragraph, one primary action.
  const welcome = page.getByTestId('welcome-empty-state');
  await expect(welcome).toContainText('Pick up where you left off.');
  await expect(welcome).toContainText(
    'Add notes from your last session to prepare a brief for your next one.',
  );

  await addNotes(page, NOTE_ONE_TITLE, NOTE_ONE);
  await waitUntilSaved(page);
  await expect(page.getByTestId('source-budget-indicator')).toHaveText('1 of 5 sources');
  // Without an on-device model the app says so and offers the manual path. It does not offer
  // to read the notes anywhere else.
  await expect(page.getByTestId('local-ai-unavailable-note')).toContainText(
    'Your notes are never sent to the cloud instead',
  );
  await expect(page.locator('[data-testid^="extract-source-btn-"]')).toHaveCount(0);

  await addNotes(page, NOTE_TWO_TITLE, NOTE_TWO);
  await expect(page.getByTestId('source-budget-indicator')).toHaveText('2 of 5 sources');

  // Two ordinary items, created by hand: one confirmed, one left as a suggestion.
  await addItemByHand(page, {
    sourceTitle: NOTE_ONE_TITLE,
    statement: 'Store session drafts in IndexedDB first.',
    quotation: 'Confirmed decision: store session drafts in local IndexedDB first.',
    confirm: true,
  });
  await expect(page.getByTestId('evidence-inspector')).toContainText('Confirmed');
  await expect(page.getByTestId('evidence-quote-status')).toContainText('Quote found');

  await addItemByHand(page, {
    sourceTitle: NOTE_TWO_TITLE,
    statement: 'Switch storage to SQLite WASM before v0.2.',
    quotation: NOTE_TWO,
    confirm: false,
  });
  // The newer note did not replace the confirmed decision by being newer.
  await expect(page.getByTestId('needs-review-suggested-group')).toContainText('Suggested (1)');
  await page.getByTestId('review-tab-current').click();
  await expect(reviewRow(page, 'Store session drafts in IndexedDB first.')).toBeVisible();
  await expect(reviewRow(page, 'Switch storage to SQLite WASM')).toHaveCount(0);

  // Compare the two and decide explicitly. Nothing is preselected.
  await page.getByTestId('review-tab-needs-review').click();
  await reviewRow(page, 'Switch storage to SQLite WASM').click();
  await page.getByTestId('compare-with-another-btn').click();
  const comparison = page.getByTestId('conflict-comparison-view');
  await expect(comparison).toBeVisible();
  await expect(page.getByTestId('view-title')).toHaveText('Compare');
  await expect(comparison.getByTestId('choose-current-left')).not.toBeChecked();
  await expect(comparison.getByTestId('choose-current-right')).not.toBeChecked();
  await expect(comparison.getByTestId('apply-comparison-decision-btn')).toBeDisabled();

  // This time the owner decides the newer proposal replaces the earlier decision.
  await comparison.getByTestId('choose-current-left').check();
  await comparison.getByTestId('other-outcome-supersede').check();
  await comparison.getByTestId('apply-comparison-decision-btn').click();

  await expect(page.getByTestId('review-screen')).toBeVisible();
  await page.getByTestId('review-tab-current').click();
  await expect(reviewRow(page, 'Switch storage to SQLite WASM')).toBeVisible();
  await expect(reviewRow(page, 'Store session drafts in IndexedDB first.')).toHaveCount(0);
  await page.getByTestId('review-tab-history').click();
  await expect(reviewRow(page, 'Store session drafts in IndexedDB first.')).toContainText(
    'Superseded',
  );

  // Save the handoff.
  await page.getByTestId('nav-handoff-btn').click();
  await expect(page.getByTestId('unsaved-handoff-preview-banner')).toContainText('Draft.');
  await page.getByTestId('create-handoff-snapshot-btn').click();
  await expect(page.getByTestId('active-snapshot-status')).toHaveAttribute(
    'data-freshness',
    'current',
  );
  await expect(page.getByTestId('handoff-rendered-document')).toContainText(
    'Switch storage to SQLite WASM before v0.2.',
  );
  await waitUntilSaved(page);

  // The app saved itself for offline use during this first visit, with no extra online reload.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded' });

  await expect(page.getByTestId('header-network-chip')).toContainText('Offline');
  await page.getByTestId('nav-workspace-btn').click();
  await expect(page.getByTestId('review-screen')).toBeVisible();
  await page.getByTestId('review-tab-current').click();
  await expect(reviewRow(page, 'Switch storage to SQLite WASM')).toBeVisible();

  // Offline, a new decision can still be recorded by hand.
  await addItemByHand(page, {
    type: 'task',
    sourceTitle: NOTE_ONE_TITLE,
    statement: 'Validate keyboard focus return in dialogs.',
    quotation: 'Open task: validate keyboard focus return in dialogs.',
    confirm: true,
  });
  await waitUntilSaved(page);

  // The saved handoff is now behind the project, and says so, even offline.
  await page.getByTestId('nav-handoff-btn').click();
  await expect(page.getByTestId('active-snapshot-status')).toHaveAttribute(
    'data-freshness',
    'needs_review',
  );
  await page.getByTestId('create-handoff-snapshot-btn').click();
  await expect(page.getByTestId('active-snapshot-status')).toHaveAttribute(
    'data-freshness',
    'current',
  );

  // Real downloads while offline.
  await page.getByTestId('handoff-download-menu-btn').click();
  const [markdownDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-markdown-btn').click(),
  ]);
  expect(markdownDownload.suggestedFilename()).toMatch(/^rebrief-handoff-.+\.md$/);
  const markdown = fs.readFileSync((await markdownDownload.path())!, 'utf8');
  expect(markdown).toContain('- Status: **Current**');
  expect(markdown).toContain('Switch storage to SQLite WASM before v0.2.');
  expect(markdown).toContain('Validate keyboard focus return in dialogs.');
  expect(markdown).toContain(NOTE_ONE_TITLE);
  // The superseded decision is history, not a current decision.
  expect(markdown.indexOf('Store session drafts in IndexedDB first.')).toBeGreaterThan(
    markdown.indexOf('Switch storage to SQLite WASM before v0.2.'),
  );

  await page.getByTestId('handoff-download-menu-btn').click();
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-json-btn').click(),
  ]);
  const manifest = JSON.parse(fs.readFileSync((await jsonDownload.path())!, 'utf8')) as {
    format: string;
    exportStatus: { label: string; freshness: string };
    snapshot: {
      activeDecisions: { statement: string }[];
      sourceManifest: { title: string; contentHash: string }[];
    };
  };
  expect(manifest.format).toBe('rebrief.handoff.manifest.v1');
  expect(manifest.exportStatus).toMatchObject({ label: 'Current', freshness: 'current' });
  expect(manifest.snapshot.activeDecisions.map((d) => d.statement)).toEqual([
    'Switch storage to SQLite WASM before v0.2.',
  ]);
  expect(manifest.snapshot.sourceManifest.map((s) => s.title)).toEqual([
    NOTE_ONE_TITLE,
    NOTE_TWO_TITLE,
  ]);
  expect(
    manifest.snapshot.sourceManifest.every((s) => /^[0-9a-f]{64}$/.test(s.contentHash)),
  ).toBe(true);

  await context.setOffline(false);

  // Through the whole journey the app talked to nothing but its own origin.
  expect(external.map((r) => r.url)).toEqual([]);
});

test('offline shell: opening a file of the app directly does not replace the saved app page', async ({
  context,
  page,
}) => {
  await removePromptApi(page);
  await page.goto('/');
  await expect(page.getByTestId('welcome-empty-state')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Make sure this page is controlled by the worker before the next navigation.
  await page.reload();
  await expect(page.getByTestId('welcome-empty-state')).toBeVisible();

  // The user opens one of the app's own files in the tab, for example its icon.
  const iconResponse = await page.goto('/icon.svg');
  expect(iconResponse?.headers()['content-type']).toContain('image/svg');

  // Offline, the app address must still open the app, not the icon.
  await context.setOffline(true);
  await page.goto('/');
  await expect(page.getByTestId('welcome-empty-state')).toContainText('Pick up where you left off.');
  await context.setOffline(false);
});
