import type { TorrentInspection } from '../../../server/torrents-api.js';
import { insideText } from '../inside.js';

// Step 4.6: what a torrent holds, under its stats. Warnings are only for
// problems the file list makes certain; everything else is plain text.
export function TorrentInside({
  inspection,
}: {
  inspection: TorrentInspection | null;
}) {
  if (!inspection) return null;
  const { warnings, lines } = insideText(inspection);
  if (warnings.length === 0 && lines.length === 0) return null;
  return (
    <div class="torrent__inside">
      {warnings.map((warning) => (
        <p class="torrent__warning" key={warning}>
          <span aria-hidden="true">⚠ </span>
          <span class="visually-hidden">Warning: </span>
          {warning}
        </p>
      ))}
      {lines.map((line) => (
        <p class="torrent__fact" key={line}>
          {line}
        </p>
      ))}
    </div>
  );
}
