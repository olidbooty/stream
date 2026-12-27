import { formatClock } from './format.js';

// Step 3.9: the seek bar's map of what is on disk (3.8's segments) and what
// the browser has buffered. Pure, so it is tested without a video.

// [start, end] as shares of the file or video, 0 to 1.
export type Span = [number, number];

// The fully downloaded segments, merged into spans. A segment still being
// filled counts as missing. Bytes map to time linearly, so with a variable
// bitrate the spans are approximate.
export function downloadedSpans(segments: number[]): Span[] {
  const spans: Span[] = [];
  const width = 1 / segments.length;
  segments.forEach((share, index) => {
    if (share < 1) return;
    const last = spans[spans.length - 1];
    if (last && Math.abs(last[1] - index * width) < 1e-9) {
      last[1] = (index + 1) * width;
    } else {
      spans.push([index * width, (index + 1) * width]);
    }
  });
  return spans;
}

// video.buffered, in seconds, as shares of the duration.
export function bufferedSpans(
  ranges: [number, number][],
  duration: number,
): Span[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  return ranges.map(([start, end]) => [
    Math.max(start / duration, 0),
    Math.min(end / duration, 1),
  ]);
}

// A CSS gradient that is `color` over the spans and clear elsewhere.
export function spansGradient(spans: Span[], color: string): string {
  const stops = ['transparent 0%'];
  for (const [start, end] of spans) {
    const a = `${(start * 100).toFixed(2)}%`;
    const b = `${(end * 100).toFixed(2)}%`;
    stops.push(`transparent ${a}`, `${color} ${a}`, `${color} ${b}`);
    stops.push(`transparent ${b}`);
  }
  stops.push('transparent 100%');
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

// At most this many spans are read out; the rest are counted.
const SPOKEN_SPANS = 4;

// What a screen reader hears for the map, next to the seek bar's own time:
// "Downloaded: 0:00 to 12:30 and 40:00 to 45:00".
export function downloadedText(spans: Span[], duration: number): string {
  if (spans.length === 0) return 'Downloaded: nothing yet';
  if (spans.length === 1 && spans[0][0] === 0 && spans[0][1] >= 1 - 1e-9) {
    return 'Downloaded: all of it';
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    const share = spans.reduce((sum, [a, b]) => sum + b - a, 0);
    return `Downloaded: ${Math.round(share * 100)}%`;
  }
  const said = spans.slice(0, SPOKEN_SPANS).map(
    ([a, b]) =>
      // The end rounds up, so a short part never reads "0:00 to 0:00".
      `${formatClock(a * duration)} to ${formatClock(Math.min(Math.ceil(b * duration - 1e-6), duration))}`,
  );
  const more = spans.length - SPOKEN_SPANS;
  if (more > 0) said.push(`${more} more part${more === 1 ? '' : 's'}`);
  const last = said.pop();
  return `Downloaded: ${said.length ? `${said.join(', ')} and ` : ''}${last}`;
}
