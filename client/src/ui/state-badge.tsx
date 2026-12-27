import type { StateLabel } from '../format.js';

export function StateBadge({ tone, label }: StateLabel) {
  return (
    <span class="state-badge" data-tone={tone}>
      {label}
    </span>
  );
}
