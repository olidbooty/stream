import { type ComponentChildren, render } from 'preact';
import type { TorrentSummary } from '../../server/torrents-api.js';
import type { Api } from './api.js';
import { el } from './ui/dom.js';
import { FileList } from './ui/file-list.js';
import { TorrentRow } from './ui/torrent-row.js';

export interface TorrentListOptions {
  api: Pick<
    Api,
    | 'getTorrent'
    | 'removeTorrent'
    | 'addMagnet'
    | 'pauseTorrent'
    | 'resumeTorrent'
  >;
  // Asks before Remove, which deletes the downloaded files.
  confirm(message: string): Promise<boolean>;
  // Called after a pause, resume, remove or retry, e.g. to refresh the list at once.
  onChanged(): void;
}

export interface TorrentList {
  element: HTMLElement;
  update(torrents: TorrentSummary[]): void;
  // Dims the list while live updates are down, as it may be out of date.
  setStale(stale: boolean): void;
}

interface Entry {
  torrent: TorrentSummary;
  expanded: boolean;
  files: ComponentChildren;
  actionError: string | null;
  // The expanded file list is still waiting for the metadata.
  filesPending: boolean;
  loading: boolean;
}

function Note({ text }: { text: string }) {
  return <p class="torrent__files-note">{text}</p>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}

export function torrentList({
  api,
  confirm,
  onChanged,
}: TorrentListOptions): TorrentList {
  // In the server's order.
  let entries: Entry[] = [];
  const element = el('section', {
    className: 'torrent-list',
    attrs: { 'aria-labelledby': 'list-heading' },
  });

  function draw(): void {
    render(
      <>
        <h2 id="list-heading">Torrents</h2>
        <p class="torrent-list__empty" hidden={entries.length > 0}>
          No torrents yet. Add a magnet link or a .torrent file above.
        </p>
        <ul class="torrent-list__items" hidden={entries.length === 0}>
          {entries.map((entry) => (
            // Keyed, so a row keeps its elements (and focus) as the list
            // reorders.
            <TorrentRow
              key={entry.torrent.infoHash}
              torrent={entry.torrent}
              expanded={entry.expanded}
              files={entry.files}
              actionError={entry.actionError}
              onToggle={() => toggle(entry)}
              onRemove={() => void remove(entry)}
              onRetry={() => void retry(entry)}
              onTogglePause={() => void togglePause(entry)}
            />
          ))}
        </ul>
      </>,
      element,
    );
  }

  function setFiles(entry: Entry, files: ComponentChildren): void {
    entry.files = files;
    draw();
  }

  function setActionError(entry: Entry, message: string | null): void {
    entry.actionError = message;
    draw();
  }

  function toggle(entry: Entry): void {
    entry.expanded = !entry.expanded;
    draw();
    if (entry.expanded) void loadFiles(entry);
  }

  // Fetched only when a row is opened, then again only once the metadata
  // turns up, rather than every second.
  async function loadFiles(entry: Entry): Promise<void> {
    entry.loading = true;
    if (!entry.filesPending) setFiles(entry, <Note text="Loading files…" />);
    try {
      const detail = await api.getTorrent(entry.torrent.infoHash);
      if (detail.state === 'error') {
        entry.filesPending = false;
        setFiles(
          entry,
          <Note text="This torrent failed, so it has no files." />,
        );
      } else if (!detail.hasMetadata || !detail.files) {
        entry.filesPending = true;
        setFiles(
          entry,
          <Note text="File list not known yet: it is still coming from peers." />,
        );
      } else {
        entry.filesPending = false;
        setFiles(
          entry,
          detail.files.length > 0 ? (
            <FileList detail={detail} />
          ) : (
            <Note text="No files." />
          ),
        );
      }
    } catch (err) {
      entry.filesPending = false;
      setFiles(
        entry,
        <Note text={`Couldn't load the files: ${errorMessage(err)}`} />,
      );
    } finally {
      entry.loading = false;
    }
  }

  async function remove(entry: Entry): Promise<void> {
    const name = entry.torrent.name ?? entry.torrent.infoHash;
    const ok = await confirm(
      `Remove ${name}? Its downloaded files will be deleted.`,
    );
    if (!ok) return;
    setActionError(entry, null);
    try {
      await api.removeTorrent(entry.torrent.infoHash);
      onChanged();
    } catch (err) {
      setActionError(entry, `Couldn't remove it: ${errorMessage(err)}`);
    }
  }

  // Decision #22: adding a failed torrent again is how it is retried.
  async function retry(entry: Entry): Promise<void> {
    setActionError(entry, null);
    try {
      await api.addMagnet(entry.torrent.magnetURI);
      onChanged();
    } catch (err) {
      setActionError(entry, `Couldn't retry: ${errorMessage(err)}`);
    }
  }

  async function togglePause(entry: Entry): Promise<void> {
    const paused = entry.torrent.state === 'paused';
    const { infoHash } = entry.torrent;
    setActionError(entry, null);
    try {
      await (paused ? api.resumeTorrent(infoHash) : api.pauseTorrent(infoHash));
      onChanged();
    } catch (err) {
      setActionError(
        entry,
        `Couldn't ${paused ? 'resume' : 'pause'} it: ${errorMessage(err)}`,
      );
    }
  }

  draw();
  return {
    element,
    update(torrents) {
      const known = new Map(
        entries.map((entry) => [entry.torrent.infoHash, entry]),
      );
      const reload: Entry[] = [];
      entries = torrents.map((torrent) => {
        const entry = known.get(torrent.infoHash);
        if (!entry) {
          return {
            torrent,
            expanded: false,
            files: null,
            actionError: null,
            filesPending: false,
            loading: false,
          };
        }
        const wasFailed = entry.torrent.state === 'error';
        const wasSeeding = entry.torrent.state === 'seeding';
        entry.torrent = torrent;
        const metadataArrived = entry.filesPending && torrent.hasMetadata;
        const retried = wasFailed && torrent.state !== 'error';
        // The file list marks files Downloading or Downloaded.
        const finished = !wasSeeding && torrent.state === 'seeding';
        if (
          entry.expanded &&
          !entry.loading &&
          (metadataArrived || retried || finished)
        ) {
          reload.push(entry);
        }
        return entry;
      });
      draw();
      for (const entry of reload) void loadFiles(entry);
    },
    setStale(stale) {
      element.dataset.stale = String(stale);
    },
  };
}
