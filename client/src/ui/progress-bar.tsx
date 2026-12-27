import { formatPercent } from '../format.js';

// A native <progress>, so screen readers announce it without extra ARIA.
export function ProgressBar({
  label,
  fraction,
}: {
  label: string;
  fraction: number;
}) {
  return (
    <progress class="progress" max={1} value={fraction} aria-label={label}>
      {formatPercent(fraction)}
    </progress>
  );
}
