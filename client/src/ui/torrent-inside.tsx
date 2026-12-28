import type { ComponentChildren } from 'preact';
import type { TorrentInspection } from '../../../server/torrents-api.js';
import { insideText } from '../inside.js';

// Step 4.6: what a torrent holds. A closed tile shows one line of facts and
// a few words per warning, so it stays small; warnings are only for problems
// the file list makes certain. `more` (the tile's "…" button) ends the facts
// line, and is there even before there are facts.
export function TorrentInside({
  inspection,
  expanded,
  more,
}: {
  inspection: TorrentInspection | null;
  expanded: boolean;
  more: ComponentChildren;
}) {
  const { warnings, summary } = inspection
    ? insideText(inspection)
    : { warnings: [], summary: null };
  return (
    <div class="torrent__inside" data-expanded={String(expanded)}>
      {warnings.map((warning) => (
        <p class="torrent__warning" key={warning.short}>
          <span aria-hidden="true">⚠ </span>
          <span class="visually-hidden">Warning: </span>
          {expanded ? warning.message : warning.short}
        </p>
      ))}
      <div class="torrent__summary">
        {summary && <p class="torrent__fact">{summary}</p>}
        {more}
      </div>
    </div>
  );
}

// The rest, shown above the file list once the tile is open.
export function TorrentInsideDetails({
  id,
  hidden,
  inspection,
}: {
  id: string;
  hidden: boolean;
  inspection: TorrentInspection | null;
}) {
  const details = inspection ? insideText(inspection).details : [];
  // Kept even when empty, so the toggle's aria-controls always names it.
  return (
    <div
      class="torrent__inside-details"
      id={id}
      hidden={hidden || details.length === 0}
    >
      {details.map((line) => (
        <p class="torrent__fact" key={line}>
          {line}
        </p>
      ))}
    </div>
  );
}
