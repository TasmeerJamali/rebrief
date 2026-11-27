import { INPUT_BUDGET } from './limits';

export interface SourceTextChunk {
  readonly index: number;
  readonly totalChunks: number;
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

/**
 * Splits a source revision into conservative, bounded single-turn chunks for on-device AI.
 * Never equates character ceiling (20,000 chars) with on-device token window (9,216 tokens).
 */
export function chunkSourceForOnDevice(
  rawContent: string,
  maxChunkChars: number = INPUT_BUDGET.DEFAULT_ON_DEVICE_CHUNK_CHARS,
): SourceTextChunk[] {
  const safeMax = Math.max(
    INPUT_BUDGET.MIN_ON_DEVICE_CHUNK_CHARS,
    Math.min(maxChunkChars, INPUT_BUDGET.MAX_ON_DEVICE_CHUNK_CHARS),
  );
  const content = rawContent.replace(/\r\n/g, '\n');
  if (content.trim().length === 0) {
    return [];
  }

  if (content.length <= safeMax) {
    return [
      {
        index: 0,
        totalChunks: 1,
        text: content,
        startOffset: 0,
        endOffset: content.length,
      },
    ];
  }

  const slices: Array<{ start: number; end: number }> = [];
  let cursor = 0;

  while (cursor < content.length) {
    let targetEnd = Math.min(cursor + safeMax, content.length);
    if (targetEnd < content.length) {
      const windowSlice = content.slice(cursor, targetEnd);
      const minBreakDistance = Math.floor(safeMax * 0.45);

      const doubleNewline = windowSlice.lastIndexOf('\n\n');
      const singleNewline = windowSlice.lastIndexOf('\n');
      const sentenceBreak = Math.max(
        windowSlice.lastIndexOf('. '),
        windowSlice.lastIndexOf('? '),
        windowSlice.lastIndexOf('! '),
      );
      const spaceBreak = windowSlice.lastIndexOf(' ');

      if (doubleNewline >= minBreakDistance) {
        targetEnd = cursor + doubleNewline + 2;
      } else if (singleNewline >= minBreakDistance) {
        targetEnd = cursor + singleNewline + 1;
      } else if (sentenceBreak >= minBreakDistance) {
        targetEnd = cursor + sentenceBreak + 2;
      } else if (spaceBreak >= minBreakDistance) {
        targetEnd = cursor + spaceBreak + 1;
      }
    }

    slices.push({ start: cursor, end: targetEnd });
    cursor = targetEnd;
  }

  return slices.map((s, idx) => ({
    index: idx,
    totalChunks: slices.length,
    text: content.slice(s.start, s.end),
    startOffset: s.start,
    endOffset: s.end,
  }));
}
