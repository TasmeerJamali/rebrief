import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEMO_UNSELECTED_PRIVATE_SENTINEL,
  SYNTHETIC_SAMPLE_SOURCES,
} from '../../src/domain/sampleData';
import { findPrivateMarkedRanges } from '../../src/domain/evidence';
import { INPUT_BUDGET } from '../../src/domain/limits';

/**
 * The files in sample-data/ are the same fictional notes the app loads with "Try sample
 * project". This keeps the two from drifting apart.
 */

const KEYS = ['sourceA', 'sourceB', 'sourceC', 'sourceD', 'sourceBRevisedReplacement'] as const;

describe('sample notes', () => {
  it('the files in sample-data/ match what the app loads, word for word', () => {
    for (const key of KEYS) {
      const sample = SYNTHETIC_SAMPLE_SOURCES[key];
      const onDisk = fs
        .readFileSync(path.join('sample-data', sample.fileName), 'utf8')
        .replace(/\r\n/g, '\n')
        .replace(/\n$/, '');
      expect(onDisk, sample.fileName).toBe(sample.content);
    }
  });

  it('every sample note fits the import limits and says it is fictional', () => {
    for (const key of KEYS) {
      const { content } = SYNTHETIC_SAMPLE_SOURCES[key];
      expect(content.length).toBeLessThanOrEqual(INPUT_BUDGET.MAX_SOURCE_CHARS);
      expect(content).toContain('Fictional sample material');
    }
  });

  it('the private marker sits in one note only, inside a passage labelled private', () => {
    const holders = KEYS.filter((key) =>
      SYNTHETIC_SAMPLE_SOURCES[key].content.includes(DEMO_UNSELECTED_PRIVATE_SENTINEL),
    );
    expect(holders).toEqual(['sourceD']);

    const content = SYNTHETIC_SAMPLE_SOURCES.sourceD.content;
    const at = content.indexOf(DEMO_UNSELECTED_PRIVATE_SENTINEL);
    const ranges = findPrivateMarkedRanges(content);
    expect(ranges.some((r) => at >= r.start && at < r.end)).toBe(true);
    // The other notes have no passage labelled private.
    for (const key of ['sourceA', 'sourceB', 'sourceC', 'sourceBRevisedReplacement'] as const) {
      expect(findPrivateMarkedRanges(SYNTHETIC_SAMPLE_SOURCES[key].content)).toEqual([]);
    }
  });
});
