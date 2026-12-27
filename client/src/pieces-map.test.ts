import { describe, expect, it } from 'vitest';
import {
  bufferedSpans,
  downloadedSpans,
  downloadedText,
  spansGradient,
} from './pieces-map.js';

describe('pieces map (step 3.9)', () => {
  it('merges the downloaded segments into spans, leaving part-done ones out', () => {
    expect(downloadedSpans([1, 1, 0.5, 0, 1])).toEqual([
      [0, 0.4],
      [0.8, 1],
    ]);
    expect(downloadedSpans([0, 0])).toEqual([]);
    expect(downloadedSpans([1])).toEqual([[0, 1]]);
  });

  it('turns the buffered seconds into shares of the duration', () => {
    expect(bufferedSpans([[10, 30]], 100)).toEqual([[0.1, 0.3]]);
    expect(bufferedSpans([[10, 300]], 100)).toEqual([[0.1, 1]]);
    expect(bufferedSpans([[0, 1]], Number.NaN)).toEqual([]);
  });

  it('draws spans as hard stops in one colour', () => {
    expect(spansGradient([[0.1, 0.25]], 'red')).toBe(
      'linear-gradient(to right, transparent 0%, transparent 10.00%, red 10.00%, red 25.00%, transparent 25.00%, transparent 100%)',
    );
  });

  it('reads the spans out as times', () => {
    expect(downloadedText([], 100)).toBe('Downloaded: nothing yet');
    expect(downloadedText([[0, 1]], 100)).toBe('Downloaded: all of it');
    expect(downloadedText([[0, 0.25]], 3000)).toBe('Downloaded: 0:00 to 12:30');
    expect(
      downloadedText(
        [
          [0, 0.25],
          [0.8, 1],
        ],
        3000,
      ),
    ).toBe('Downloaded: 0:00 to 12:30 and 40:00 to 50:00');
    const many = Array.from(
      { length: 6 },
      (_, i) => [i / 10, i / 10 + 0.05] as [number, number],
    );
    expect(downloadedText(many, 1000)).toBe(
      'Downloaded: 0:00 to 0:50, 1:40 to 2:30, 3:20 to 4:10, 5:00 to 5:50 and 2 more parts',
    );
    // Before the length is known.
    expect(downloadedText([[0, 0.5]], Number.NaN)).toBe('Downloaded: 50%');
  });
});
