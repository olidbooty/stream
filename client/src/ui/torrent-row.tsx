import type { ComponentChildren } from 'preact';
import type { TorrentSummary } from '../../../server/torrents-api.js';
import { formatBytes, formatSpeed, stateLabel } from '../format.js';
import { playHref } from '../player-route.js';
import { Button, LinkButton } from './button.js';
import { useUniqueId } from './dom.js';
import { ProgressBar } from './progress-bar.js';
import { StateBadge } from './state-badge.js';
import { TorrentInside, TorrentInsideDetails } from './torrent-inside.js';

export interface TorrentRowProps {
  torrent: TorrentSummary;
  expanded: boolean;
  // What the expanded area shows: a file list or a short note.
  files?: ComponentChildren;
  // An error from Pause, Resume, Remove or Retry, or null for none.
  actionError?: string | null;
  onToggle(): void;
  onRemove(): void;
  onRetry(): void;
  onTogglePause(): void;
}

// Only the selected files download (Decision #18), so when that is less than
// the whole torrent both sizes are shown.
function size({ length, selectedLength }: TorrentSummary): string {
  if (length === null) return 'Size not known yet';
  if (selectedLength === null || selectedLength >= length) {
    return formatBytes(length);
  }
  return `${formatBytes(selectedLength)} of ${formatBytes(length)} selected`;
}

function stats(torrent: TorrentSummary): string {
  const parts = [
    size(torrent),
    `${torrent.numPeers} ${torrent.numPeers === 1 ? 'peer' : 'peers'}`,
    `↓ ${formatSpeed(torrent.downloadSpeed)}`,
    `↑ ${formatSpeed(torrent.uploadSpeed)}`,
  ];
  return parts.join(' · ');
}

// One torrent in the list. The list renders it again every second, and
// Preact only changes what differs, so the elements a user may be focused
// on or clicking stay put.
export function TorrentRow({
  torrent,
  expanded,
  files,
  actionError = null,
  onToggle,
  onRemove,
  onRetry,
  onTogglePause,
}: TorrentRowProps) {
  const filesId = useUniqueId('files');
  const detailsId = useUniqueId('inside');
  const controls = `${detailsId} ${filesId}`;
  const failed = torrent.state === 'error';
  const playable = !failed && torrent.mainFile !== null;
  return (
    <li
      class="torrent"
      data-info-hash={torrent.infoHash}
      data-state={torrent.state}
    >
      <div class="torrent__head">
        <button
          class="torrent__toggle"
          type="button"
          aria-expanded={expanded}
          aria-controls={controls}
          onClick={onToggle}
        >
          {/* A magnet link has no name until its metadata arrives. */}
          <span class="torrent__name">{torrent.name ?? torrent.infoHash}</span>
        </button>
        <StateBadge {...stateLabel(torrent)} />
      </div>
      <ProgressBar label="Download progress" fraction={torrent.progress} />
      <p class="torrent__stats">{stats(torrent)}</p>
      <TorrentInside
        inspection={failed ? null : torrent.inspection}
        expanded={expanded}
        more={
          // The tile's second way in: "…" says there is more, without a
          // second arrow. Opens the same area as the name.
          <button
            class="torrent__more"
            type="button"
            aria-expanded={expanded}
            aria-controls={controls}
            aria-label={
              expanded ? 'Show less' : 'Show more: sound, subtitles and files'
            }
            onClick={onToggle}
          >
            {expanded ? 'Less' : '…'}
          </button>
        }
      />
      <p class="torrent__error" hidden={!failed}>
        {failed ? (torrent.errorMessage ?? '') : ''}
      </p>
      <p class="torrent__error" role="alert" hidden={actionError === null}>
        {actionError ?? ''}
      </p>
      <div class="torrent__actions">
        {/* Opens the player on the main video, once there is one to play. */}
        <LinkButton
          variant="primary"
          href={
            playable
              ? playHref(torrent.infoHash, torrent.mainFile as number)
              : '#'
          }
          hidden={!playable}
        >
          Play
        </LinkButton>
        <Button hidden={failed} onClick={onTogglePause}>
          {torrent.state === 'paused' ? 'Resume' : 'Pause'}
        </Button>
        <Button hidden={!failed} onClick={onRetry}>
          Retry
        </Button>
        <Button variant="danger" onClick={onRemove}>
          Remove
        </Button>
      </div>
      <TorrentInsideDetails
        id={detailsId}
        hidden={!expanded}
        inspection={failed ? null : torrent.inspection}
      />
      <div class="torrent__files" id={filesId} hidden={!expanded}>
        {files}
      </div>
    </li>
  );
}
