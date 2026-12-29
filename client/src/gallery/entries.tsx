import type { ComponentChild } from 'preact';
import type { IndexerRow, IndexersInfo } from '../../../server/indexers.js';
import type { LeftoversInfo } from '../../../server/leftovers.js';
import type { MediaVideo } from '../../../server/media-folder.js';
import type { PosterAnswer, PostersStatus } from '../../../server/posters.js';
import type { ProwlarrStatus } from '../../../server/prowlarr-runner.js';
import type { SettingsInfo } from '../../../server/settings-api.js';
import type { TorrentSummary } from '../../../server/torrents-api.js';
import { ApiError } from '../api.js';
import { isDownloadSlow, slowDownloadMessage } from '../buffer-health.js';
import { playerStats, type StateLabel, stateLabel } from '../format.js';
import { HelpGuide } from '../help-guide.js';
import { STATUS_MESSAGES } from '../live-updates.js';
import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  mediaErrorProblem,
  type PlaybackProblem,
  pictureMissingProblem,
} from '../media-error.js';
import { mediaList } from '../media-list.js';
import { posterSettings } from '../poster-settings.js';
import {
  SAMPLE_NOW,
  sampleDetail,
  sampleInspection,
  sampleResult,
  sampleSummary,
  sampleTrack,
  sampleWork,
} from '../sample-data.js';
import { groupResults, VERSIONS_SHOWN } from '../search-groups.js';
import {
  type SearchForm,
  SearchPage,
  type SearchStatus,
} from '../search-page.js';
import { searchSettings } from '../search-settings.js';
import type { Result } from '../search-text.js';
import { settingsPanel } from '../settings-panel.js';
import { torrentForm } from '../torrent-form.js';
import { torrentList } from '../torrent-list.js';
import { tvPlaylist } from '../tv-playlist.js';
import { Button } from '../ui/button.js';
import { confirmDialog } from '../ui/confirm-dialog.js';
import { Field } from '../ui/field.js';
import { FileList } from '../ui/file-list.js';
import {
  type ControlsState,
  PlayerControls,
  RATES,
  rateLabel,
} from '../ui/player-controls.js';
import { PlayerMenu } from '../ui/player-menu.js';
import { ProgressBar } from '../ui/progress-bar.js';
import { SearchGroup } from '../ui/search-group.js';
import {
  SearchResultTile,
  type SearchResultTileProps,
} from '../ui/search-result.js';
import { StateBadge } from '../ui/state-badge.js';
import { StatusBanner } from '../ui/status-banner.js';
import { TorrentRow, type TorrentRowProps } from '../ui/torrent-row.js';
import {
  type PlayerStatusAction,
  type PlayerStatusTone,
  VideoPlayer,
} from '../ui/video-player.js';

// One component in one state, rendered from sample data with no server.
// Step 5.3: a film with subtitles, an episode a Roku can't play, a sample.
const MEDIA_VIDEOS: MediaVideo[] = [
  {
    id: '0123456789abcdef',
    name: 'Holiday 2024.mp4',
    path: 'Holiday 2024/Holiday 2024.mp4',
    length: 1_400_000_000,
    media: 'video',
    sample: false,
    episode: null,
    title: 'Holiday 2024',
    subtitles: [{ id: '1123456789abcdef', language: 'en' }],
    roku: [],
    next: null,
  },
  {
    id: '2123456789abcdef',
    name: 'Show.S01E02.x265.mkv',
    path: 'Show/Season 1/Show.S01E02.x265.mkv',
    length: 350_000_000,
    media: 'video-may-not-play',
    sample: false,
    episode: null,
    title: 'Show S01E02',
    subtitles: [],
    roku: ['HEVC video'],
    next: null,
  },
  {
    id: '3123456789abcdef',
    name: 'Sample.mp4',
    path: 'Holiday 2024/Sample.mp4',
    length: 20_000_000,
    media: 'video',
    sample: true,
    episode: null,
    title: 'Sample',
    subtitles: [],
    roku: [],
    next: null,
  },
];

// A component's markup, or the element a page module made.
export interface GalleryEntry {
  component: string;
  state: string;
  render(): ComponentChild | HTMLElement;
}

const MAGNET_HASH = 'c9e15763f722f23e98a29decdfae341b98d53056';

// A magnet link before its metadata arrives: no name, size or peers yet.
const pendingMagnet = sampleSummary({
  infoHash: MAGNET_HASH,
  name: null,
  magnetURI: `magnet:?xt=urn:btih:${MAGNET_HASH}`,
  hasMetadata: false,
  ready: false,
  length: null,
  selectedLength: null,
  mainFile: null,
  progress: 0,
  numPeers: 0,
  downloadSpeed: 0,
  uploadSpeed: 0,
  state: 'connecting',
  inspection: null,
});

// A season pack whose first episode's header has been read (step 4.6).
const season = sampleSummary({
  name: 'Made Up Show S01 1080p',
  inspection: sampleInspection({
    mainVideos: 8,
    video: {
      index: 0,
      check: 'done',
      duration: 2_820,
      tracks: [
        sampleTrack({
          type: 'video',
          codec: 'hevc',
          profile: 'Main 10',
          width: 1920,
          height: 1080,
        }),
        sampleTrack({ codec: 'eac3', channels: 6, language: 'eng' }),
        sampleTrack({
          codec: 'aac',
          channels: 2,
          language: 'jpn',
          default: false,
        }),
        sampleTrack({
          type: 'subtitle',
          codec: 'subrip',
          language: 'eng',
        }),
        sampleTrack({
          type: 'subtitle',
          codec: 'subrip',
          language: 'eng',
          forced: true,
        }),
        sampleTrack({
          type: 'subtitle',
          codec: 'hdmv_pgs_subtitle',
          language: 'spa',
        }),
      ],
    },
  }),
});

const failed = sampleSummary({
  infoHash: 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c',
  name: 'Big Buck Bunny',
  progress: 0,
  numPeers: 0,
  downloadSpeed: 0,
  uploadSpeed: 0,
  state: 'error',
  errorMessage: 'ENOSPC: no space left on device, write',
});

const seeding = sampleSummary({
  infoHash: '6a9759bffd5c0af65319979fb7832189f4f3c35d',
  name: 'Cosmos Laundromat',
  // A single-file torrent: everything is selected.
  length: 1_150_000_000,
  selectedLength: 1_150_000_000,
  progress: 1,
  downloadSpeed: 0,
  state: 'seeding',
});

const paused = sampleSummary({
  state: 'paused',
  numPeers: 0,
  downloadSpeed: 0,
  uploadSpeed: 0,
});

// Every badge tone. A Record, so a new tone doesn't type-check until it is
// shown here too.
const BADGE_TORRENTS: Record<StateLabel['tone'], TorrentSummary> = {
  connecting: pendingMagnet,
  checking: sampleSummary({ state: 'connecting', ready: false }),
  downloading: sampleSummary(),
  seeding,
  noPeers: sampleSummary({ ...pendingMagnet, state: 'noPeers' }),
  paused,
  diskFull: sampleSummary({
    state: 'diskFull',
    numPeers: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
  }),
  error: failed,
};

// The server's answers for the torrent list, with no network.
const stubApi = {
  async getTorrent(infoHash: string) {
    if (infoHash === MAGNET_HASH) {
      return { ...pendingMagnet, files: null, mainFile: null, videos: null };
    }
    return sampleDetail({ infoHash });
  },
  async removeTorrent() {},
  async pauseTorrent() {},
  async resumeTorrent() {},
  async addMagnet(): Promise<TorrentSummary> {
    throw new ApiError(409, 'This torrent has already been added');
  },
  async addTorrentFile() {
    return sampleSummary();
  },
};

function row(
  torrent: TorrentSummary,
  props: Partial<TorrentRowProps> = {},
): ComponentChild {
  // Rows are list items; the list supplies their spacing.
  return (
    <ul class="torrent-list__items">
      <TorrentRow
        torrent={torrent}
        expanded={false}
        onToggle={() => {}}
        onRemove={() => {}}
        onRetry={() => {}}
        onTogglePause={() => {}}
        {...props}
      />
    </ul>
  );
}

// An empty WebVTT file, so the gallery's tracks load without a server.
const EMPTY_VTT = 'data:text/vtt,WEBVTT';

// The player with no video source: the gallery has no server to stream from.
function player(
  message: string | null,
  tone: PlayerStatusTone = 'info',
  tracks = [{ src: EMPTY_VTT, language: 'de', label: 'German' }],
  action?: PlayerStatusAction,
  title = 'Sintel.mp4',
): ComponentChild {
  return (
    <VideoPlayer
      title={title}
      tracks={tracks}
      backHref="#"
      status={message === null ? null : { message, tone, action }}
      stats={playerStats(sampleSummary())}
    />
  );
}

// Step 3.6: the controls on their own, over a stand-in for the video.
function controls(
  state: Partial<ControlsState>,
  pieces: number[] | null = null,
): ComponentChild {
  const none = () => {};
  return (
    <div class="video-player__stage gallery__video">
      <PlayerControls
        playing={false}
        currentTime={0}
        duration={888}
        volume={1}
        muted={false}
        fullscreen={false}
        canFullscreen
        tracks={['English', 'German']}
        track={-1}
        rate={1}
        pip={false}
        canPip
        buffered={[]}
        pieces={pieces}
        {...state}
        onPlayPause={none}
        onSeek={none}
        onVolume={none}
        onMute={none}
        onFullscreen={none}
        onTrack={none}
        onRate={none}
        onPip={none}
      />
    </div>
  );
}

// The player during playback with the buffer health of step 3.5: seconds
// buffered in the stats line and, for a slow download, the warning.
function bufferPlayer(ahead: number, downloadSpeed: number): ComponentChild {
  const torrent = sampleSummary({ downloadSpeed });
  // Sintel.mp4: 129 MB over 888 s.
  const state = {
    ahead,
    currentTime: 120,
    duration: 888,
    fileLength: 129_241_752,
    downloadSpeed,
    downloaded: false,
  };
  return (
    <VideoPlayer
      title="Sintel.mp4"
      tracks={[]}
      backHref="#"
      stats={playerStats(torrent, ahead)}
      health={isDownloadSlow(state, false) ? slowDownloadMessage(state) : null}
    />
  );
}

// The player showing what step 4.2a says about a file it can't play.
function problemPlayer(problem: PlaybackProblem | null, title: string) {
  if (!problem) throw new Error('no message for this error');
  return player(
    problem.message,
    problem.tone,
    [],
    problem.retry ? { label: 'Retry', onClick: () => {} } : undefined,
    title,
  );
}

function FilesNote({ text }: { text: string }) {
  return <p class="torrent__files-note">{text}</p>;
}

function list(torrents: TorrentSummary[], stale = false): HTMLElement {
  const l = torrentList({
    api: stubApi,
    confirm: (message) =>
      confirmDialog(document.body, { message, confirmLabel: 'Remove' }),
    onChanged: () => {},
  });
  l.update(torrents);
  l.setStale(stale);
  return l.element;
}

function tv(
  playlistUrls: string[],
  dlnaName: string | null = null,
  dlnaOn = dlnaName !== null,
): HTMLElement {
  const t = tvPlaylist({
    api: {
      getTv: async () => ({ playlistUrls, dlnaName, dlnaOn }),
      saveSettings: async (changes) => ({
        diskLimitOn: false,
        diskLimit: null,
        dlnaOn,
        searchOn: false,
        archiveOn: true,
        postersOn: true,
        diskUsed: 0,
        diskLimitReached: false,
        ...changes,
      }),
    },
    clipboard: { writeText: async () => {} },
  });
  t.update(playlistUrls, dlnaName, dlnaOn);
  return t.element;
}

const GB = 1_000_000_000;

// Step 6.3: one result tile on its own, in a list as on the page.
function resultTile(props: Partial<SearchResultTileProps> = {}) {
  return (
    <ul class="search__results">
      <SearchResultTile
        result={sampleResult()}
        added={false}
        expanded={false}
        adding={false}
        error={null}
        now={SAMPLE_NOW}
        onToggle={() => {}}
        onAdd={() => {}}
        {...props}
      />
    </ul>
  );
}

const FILM = sampleWork('film', 'Made Up Film', 2026);
const SHOW = sampleWork('show', 'Made Up Show', null, 2);

const SEARCH_RESULTS = [
  sampleResult({ work: FILM }),
  sampleResult({
    id: 'r2',
    work: FILM,
    title: 'Made.Up.Film.2026.2160p.UHD.BluRay.x265.10bit.DTS-HD.MA.5.1-GRP',
    size: 18_700_000_000,
    seeders: 48,
    leechers: 60,
    published: '2026-11-30T09:00:00Z',
    indexer: 'Another Indexer',
    infoHash: 'b'.repeat(40),
    roku: ['HEVC video', 'DTS audio'],
  }),
  sampleResult({
    id: 'r3',
    work: FILM,
    title: 'Made Up Film (2026)',
    size: 1_100_000_000,
    seeders: null,
    leechers: null,
    published: '2026-06-01T00:00:00Z',
    source: 'Internet Archive',
    indexer: null,
    infoHash: null,
    webSeeded: true,
  }),
  sampleResult({
    id: 'r4',
    work: FILM,
    title: 'Made.Up.Film.2026.720p.HDTV.x264-OLD',
    size: 900_000_000,
    seeders: 3,
    leechers: 0,
    published: '2026-02-11T00:00:00Z',
    infoHash: 'c'.repeat(40),
    added: true,
  }),
  sampleResult({
    id: 'r5',
    work: FILM,
    title: 'Made.Up.Film.2026.CAM',
    size: 700_000_000,
    seeders: 0,
    leechers: 2,
    published: '2026-01-05T00:00:00Z',
    infoHash: 'd'.repeat(40),
  }),
];

// Step 6.9: a season of a show and a lone result the name can't place.
const SHOW_RESULTS = [
  sampleResult({
    id: 's1',
    title: 'Made.Up.Show.S02.1080p.WEB-DL.x264-GRP',
    size: 14_200_000_000,
    seeders: 87,
    infoHash: 'e'.repeat(40),
    work: SHOW,
  }),
  sampleResult({
    id: 's2',
    title: 'Made.Up.Show.S02E05.720p.HDTV.x264-GRP',
    size: 600_000_000,
    seeders: 21,
    infoHash: 'f'.repeat(40),
    work: { ...SHOW, episode: 5 },
  }),
  sampleResult({
    id: 'o1',
    title: 'made-up-show-extras-pack',
    size: 2_000_000_000,
    seeders: 4,
    infoHash: '1'.repeat(40),
    work: null,
  }),
];

// A made-up poster, drawn here, so the gallery needs no network.
function posterImage(top: string, bottom: string, words: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513" viewBox="0 0 342 513"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/><circle cx="171" cy="200" r="90" fill="#ffffff" fill-opacity="0.18"/><text x="171" y="430" fill="#ffffff" font-family="sans-serif" font-size="38" font-weight="700" text-anchor="middle">${words}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const FILM_POSTER: PosterAnswer = {
  poster: {
    title: 'Made Up Film',
    year: 2026,
    image: posterImage('#2f5bd3', '#14161a', 'MADE UP FILM'),
    from: 'TMDB',
  },
  reason: null,
  off: false,
};
const SHOW_POSTER: PosterAnswer = {
  poster: {
    title: 'Made Up Show',
    year: 2024,
    image: posterImage('#137333', '#14161a', 'MADE UP SHOW'),
    from: 'TVmaze',
  },
  reason: null,
  off: false,
};
const NO_KEY: PosterAnswer = {
  poster: null,
  reason: 'Film posters need a TMDB key in Settings',
  off: false,
};
const POSTERS_OFF: PosterAnswer = {
  poster: null,
  reason: 'Posters are off',
  off: true,
};

// One group on its own, as on the page.
function group(
  results: readonly Result[],
  poster: PosterAnswer | null,
  open = false,
) {
  const [item] = groupResults(results);
  if (item?.type !== 'group') throw new Error('not a group');
  const versions = open ? item.results : item.results.slice(0, VERSIONS_SHOWN);
  return (
    <ul class="search__results">
      <SearchGroup
        work={item.work}
        results={item.results}
        poster={poster}
        showPoster={!poster?.off}
        hidden={item.results.length - versions.length}
        open={open}
        onToggle={() => {}}
      >
        {versions.map((result) => (
          <SearchResultTile
            key={result.id}
            result={result}
            added={result.added}
            expanded={false}
            adding={false}
            error={null}
            now={SAMPLE_NOW}
            onToggle={() => {}}
            onAdd={() => {}}
          />
        ))}
      </SearchGroup>
    </ul>
  );
}

// The whole search page in one state. Its Search button does nothing here.
function searchPageIn(
  status: SearchStatus,
  form: Partial<SearchForm> = { query: 'made up film' },
  posters: ReadonlyMap<string, PosterAnswer> = new Map(),
) {
  return (
    <section class="search" aria-labelledby="search-heading">
      <SearchPage
        api={{
          search: async () => ({ results: [], errors: [] }),
          addSearchResult: async () => sampleSummary(),
          getPoster: async () => NO_KEY,
        }}
        inList={new Set()}
        now={() => SAMPLE_NOW}
        onAdded={() => {}}
        shown={false}
        initial={{ form, status, posters }}
      />
    </section>
  );
}

function settings(
  info: SettingsInfo,
  leftovers: LeftoversInfo = { pending: false, leftovers: [] },
): HTMLElement {
  const panel = settingsPanel({
    api: {
      getSettings: async () => info,
      saveSettings: async () => info,
      getLeftovers: async () => leftovers,
      deleteLeftover: async () => {},
    },
    confirm: (message) =>
      confirmDialog(document.body, { message, confirmLabel: 'Delete' }),
  });
  panel.update(info);
  panel.updateLeftovers(leftovers);
  return panel.element;
}

const PROWLARR_OFF: ProwlarrStatus = {
  state: 'off',
  version: null,
  progress: null,
  error: null,
};
const PROWLARR_RUNNING: ProwlarrStatus = {
  ...PROWLARR_OFF,
  state: 'running',
  version: '3.2.1.5871',
};

function site(
  name: string,
  title: string,
  overrides: Partial<IndexerRow> = {},
): IndexerRow {
  return {
    name,
    title,
    description: '',
    language: 'en-US',
    on: false,
    busy: false,
    supported: true,
    check: null,
    ...overrides,
  };
}

const TESTED = '2026-12-28T22:00:00.000Z';
const SITES: IndexersInfo = {
  available: true,
  reason: '',
  indexers: [
    site('torrentscsv', 'TorrentsCSV', {
      on: true,
      check: { ok: true, message: null, at: TESTED },
    }),
    site('knaben', 'Knaben', { busy: true }),
    site('limetorrents', 'LimeTorrents', {
      on: true,
      check: { ok: true, message: null, at: TESTED },
    }),
    site('rutracker-ru', 'RuTracker.RU', { language: 'ru-RU' }),
    site('magnetdownload', 'MagnetDownload', {
      check: {
        ok: false,
        message: 'Unable to connect to indexer, Http request timed out',
        at: TESTED,
      },
    }),
    site('1337x', '1337x', {
      supported: false,
      check: {
        ok: false,
        message: 'Unable to access 1337x.to, blocked by CloudFlare Protection.',
        at: TESTED,
      },
    }),
  ],
};

function searchSetup(
  settings: { searchOn: boolean; archiveOn?: boolean },
  prowlarr: ProwlarrStatus,
  indexers?: IndexersInfo,
  listError?: string,
): HTMLElement {
  const never = () => new Promise<never>(() => {});
  const panel = searchSettings({
    api: {
      getSettings: never,
      saveSettings: never,
      getProwlarr: never,
      removeProwlarr: never,
      getIndexers: never,
      setIndexer: never,
      checkIndexers: never,
    },
    confirm: async () => false,
    setTimer: () => {},
  });
  panel.show({
    settings: { archiveOn: true, ...settings },
    prowlarr,
    indexers,
    listError,
  });
  return panel.element;
}

// Step 6.9: posters on or off and the TMDB key, on the settings page.
function posterSetup(status: PostersStatus): HTMLElement {
  const never = () => new Promise<never>(() => {});
  const panel = posterSettings({
    api: {
      getPosters: never,
      savePosterKey: never,
      removePosterKey: never,
      saveSettings: never,
    },
  });
  panel.show(status);
  return panel.element;
}

const POSTERS_STATUS: PostersStatus = {
  on: true,
  key: null,
  credit:
    'This product uses the TMDB API but is not endorsed or certified by TMDB.',
};

export const entries: GalleryEntry[] = [
  ...(['primary', 'secondary', 'danger'] as const).map((variant) => ({
    component: 'Button',
    state: variant,
    render: () => <Button variant={variant}>Add magnet</Button>,
  })),
  {
    component: 'Button',
    state: 'disabled',
    render: () => (
      <Button variant="primary" disabled>
        Add magnet
      </Button>
    ),
  },
  {
    component: 'Field',
    state: 'text',
    render: () => (
      <Field
        label="Magnet link"
        type="text"
        name="magnet"
        placeholder="magnet:?xt=urn:btih:…"
      />
    ),
  },
  {
    component: 'Field',
    state: 'file with help',
    render: () => (
      <Field
        label=".torrent file"
        type="file"
        name="torrent"
        help="Up to 10 MB."
      />
    ),
  },
  {
    component: 'Field',
    state: 'error',
    render: () => (
      <Field
        label="Magnet link"
        type="text"
        name="magnet"
        error="Paste a magnet link first"
      />
    ),
  },
  ...Object.entries(BADGE_TORRENTS).map(([tone, torrent]) => ({
    component: 'State badge',
    state: tone,
    render: () => <StateBadge {...stateLabel(torrent)} />,
  })),
  ...[0, 0.42, 1].map((fraction) => ({
    component: 'Progress bar',
    state: `${fraction * 100}%`,
    render: () => <ProgressBar label="Download progress" fraction={fraction} />,
  })),
  {
    component: 'File list',
    state: 'main file, subtitle, may not play, sample, downloading',
    render: () => <FileList detail={sampleDetail()} />,
  },
  {
    component: 'File list',
    state: 'selection downloaded',
    render: () => (
      <FileList detail={sampleDetail({ state: 'seeding', progress: 1 })} />
    ),
  },
  {
    component: 'File list',
    state: 'every file downloading (no tags)',
    render: () => {
      const detail = sampleDetail();
      return (
        <FileList
          detail={{
            ...detail,
            files: (detail.files ?? []).map((file) => ({
              ...file,
              selected: true,
            })),
          }}
        />
      );
    },
  },
  {
    component: 'File list',
    state: 'episodes (3.14)',
    render: () => {
      const detail = sampleDetail();
      const episode = (season: number, number: number, name: string) => ({
        show: 'Made Up Show',
        season,
        episode: number,
        lastEpisode: number,
        name,
        title: `Made Up Show S0${season}E0${number} - ${name}`,
      });
      const [, video] = detail.files ?? [];
      return (
        <FileList
          detail={{
            ...detail,
            mainFile: 0,
            files: [
              {
                ...video,
                index: 0,
                name: 'Made.Up.Show.S01E01.Pilot.1080p.WEB.x264.mkv',
                path: 'Made.Up.Show.S01/Made.Up.Show.S01E01.Pilot.1080p.WEB.x264.mkv',
                subtitles: [],
                episode: episode(1, 1, 'Pilot'),
              },
              {
                ...video,
                index: 1,
                name: 'Made.Up.Show.S01E02.The.Return.1080p.WEB.x264.mkv',
                path: 'Made.Up.Show.S01/Made.Up.Show.S01E02.The.Return.1080p.WEB.x264.mkv',
                selected: false,
                subtitles: [],
                episode: episode(1, 2, 'The Return'),
              },
            ],
          }}
        />
      );
    },
  },
  ...(
    [
      ['videos with tags', MEDIA_VIDEOS],
      ['empty folder', []],
    ] as const
  ).map(([state, videos]) => ({
    component: 'Media list',
    state,
    render: () => {
      const list = mediaList({
        api: { getMediaFolder: () => Promise.reject(new Error('gallery')) },
      });
      list.show({ on: true, videos: [...videos] });
      return list.element;
    },
  })),
  {
    component: 'Torrent row',
    state: 'downloading',
    render: () => row(sampleSummary()),
  },
  {
    component: 'Torrent row',
    state: 'expanded with files',
    render: () =>
      row(sampleSummary(), {
        expanded: true,
        files: <FileList detail={sampleDetail()} />,
      }),
  },
  {
    component: 'Torrent row',
    state: 'magnet without metadata, expanded',
    render: () =>
      row(pendingMagnet, {
        expanded: true,
        files: (
          <FilesNote text="File list not known yet: it is still coming from peers." />
        ),
      }),
  },
  {
    component: 'Torrent row',
    state: 'seeding',
    render: () => row(seeding),
  },
  // Step 4.6: what a torrent holds, as soon as it is added.
  {
    component: 'Torrent row',
    state: 'checking what is inside',
    render: () =>
      row(
        sampleSummary({
          progress: 0,
          inspection: sampleInspection({
            video: { index: 1, check: 'checking', duration: null, tracks: [] },
          }),
        }),
      ),
  },
  {
    component: 'Torrent row',
    state: 'season with languages and subtitles',
    render: () => row(season),
  },
  {
    component: 'Torrent row',
    state: 'season, opened',
    render: () =>
      row(season, {
        expanded: true,
        files: <FileList detail={sampleDetail()} />,
      }),
  },
  {
    component: 'Torrent row',
    state: "warnings, couldn't check yet",
    render: () =>
      row(
        sampleSummary({
          name: 'Film.2026.1080p.WEB',
          progress: 0,
          numPeers: 1,
          downloadSpeed: 0,
          inspection: sampleInspection({
            warnings: [
              {
                kind: 'codecInstaller',
                level: 'warning',
                short: 'Asks you to install a program',
                message:
                  'Asks you to install a program to play it (Codec Setup.exe). Videos never need one; it is likely malware.',
              },
              {
                kind: 'sampleOnly',
                level: 'warning',
                short: 'Only a sample',
                message:
                  'Only a sample: every video in it is named as a sample clip.',
              },
            ],
            video: { index: 0, check: 'unknown', duration: null, tracks: [] },
          }),
        }),
      ),
  },
  {
    component: 'Torrent row',
    state: 'paused, with Resume',
    render: () => row(paused),
  },
  {
    component: 'Torrent row',
    state: 'failed, with Retry',
    render: () => row(failed),
  },
  {
    component: 'Torrent row',
    state: 'action error',
    render: () =>
      row(sampleSummary(), {
        actionError:
          "Couldn't remove it: The server answered 500 Internal Server Error",
      }),
  },
  {
    component: 'Video player',
    state: 'loading',
    render: () => player('Loading…'),
  },
  {
    component: 'Video player',
    state: 'buffering',
    render: () => player('Buffering…'),
  },
  {
    component: 'Video player',
    state: 'waiting for peers',
    render: () => player('Waiting for data from peers…'),
  },
  {
    component: 'Video player',
    state: 'playing, two subtitle tracks',
    render: () =>
      player(null, 'info', [
        { src: EMPTY_VTT, language: 'en', label: 'English' },
        { src: EMPTY_VTT, language: 'pt-br', label: 'Brazilian Portuguese' },
      ]),
  },
  {
    component: 'Video player',
    state: 'playing, buffer healthy',
    render: () => bufferPlayer(48, 1_250_000),
  },
  {
    component: 'Video player',
    state: 'download slower than the video',
    render: () => bufferPlayer(6, 60_000),
  },
  {
    component: 'Video player',
    state: 'no data arriving',
    render: () => bufferPlayer(3, 0),
  },
  {
    component: 'Video player',
    state: 'browser’s own controls (until step 3.10)',
    render: () => (
      <VideoPlayer
        title="Sintel.mp4"
        tracks={[]}
        backHref="#"
        stats={playerStats(sampleSummary())}
        nativeControls
        onNativeControlsChange={() => {}}
      />
    ),
  },
  {
    component: 'Player controls',
    state: 'paused at the start',
    render: () => controls({}),
  },
  {
    component: 'Player controls',
    state: 'playing, half volume, subtitles on',
    render: () =>
      controls({ playing: true, currentTime: 312, volume: 0.5, track: 0 }),
  },
  {
    component: 'Player controls',
    state: 'muted, full screen, past an hour',
    render: () =>
      controls({
        playing: true,
        currentTime: 4000,
        duration: 7384,
        muted: true,
        fullscreen: true,
      }),
  },
  {
    component: 'Player controls',
    state: 'downloaded parts with gaps (step 3.9)',
    render: () =>
      controls(
        { playing: true, currentTime: 200, buffered: [[190, 230]] },
        // The start, a stretch after a seek, and the end (an MP4 index).
        Array.from({ length: 200 }, (_, i) =>
          i < 60 || (i > 90 && i < 120) || i > 195 ? 1 : i === 60 ? 0.5 : 0,
        ),
      ),
  },
  {
    component: 'Player controls',
    state: 'nothing downloaded yet',
    render: () => controls({}, Array(200).fill(0)),
  },
  {
    component: 'Player controls',
    state: 'all downloaded',
    render: () =>
      controls(
        { currentTime: 500, buffered: [[480, 530]] },
        Array(200).fill(1),
      ),
  },
  {
    component: 'Player controls',
    state: 'subtitles menu open',
    render: () => (
      <div class="video-player__stage gallery__video gallery__video--menu">
        <div class="player-controls">
          <div class="player-controls__row">
            <span class="player-controls__spacer" />
            <PlayerMenu
              label="Subtitles"
              value="0"
              items={[
                { value: '-1', label: 'Off' },
                { value: '0', label: 'English' },
                { value: '1', label: 'German' },
              ]}
              onSelect={() => {}}
              initiallyOpen
            >
              Subtitles
            </PlayerMenu>
          </div>
        </div>
      </div>
    ),
  },
  {
    component: 'Player controls',
    state: 'speed menu open',
    render: () => (
      <div class="video-player__stage gallery__video gallery__video--menu">
        <div class="player-controls">
          <div class="player-controls__row">
            <span class="player-controls__spacer" />
            <PlayerMenu
              label="Speed"
              value="1.5"
              items={RATES.map((rate) => ({
                value: String(rate),
                label: rateLabel(rate),
              }))}
              onSelect={() => {}}
              initiallyOpen
            >
              1.5×
            </PlayerMenu>
          </div>
        </div>
      </div>
    ),
  },
  {
    component: 'Player controls',
    state: 'loading, no subtitles',
    render: () => controls({ duration: Number.NaN, tracks: [] }),
  },
  {
    component: 'Video player',
    state: 'next episode countdown',
    render: () => (
      <VideoPlayer
        title="Show S01E01 - Pilot"
        tracks={[]}
        backHref="#"
        upNext={{
          title: 'Show S01E02 - Paper',
          href: '#',
          seconds: 8,
          onPlay: () => {},
          onCancel: () => {},
        }}
        stats={playerStats(sampleSummary())}
      />
    ),
  },
  {
    component: 'Video player',
    state: 'format not supported',
    render: () =>
      problemPlayer(
        mediaErrorProblem(MEDIA_ERR_SRC_NOT_SUPPORTED, 'Sintel.mkv'),
        'Sintel.mkv',
      ),
  },
  {
    component: 'Video player',
    state: 'decode error',
    render: () =>
      problemPlayer(
        mediaErrorProblem(MEDIA_ERR_DECODE, 'Sintel.mp4'),
        'Sintel.mp4',
      ),
  },
  {
    component: 'Video player',
    state: 'stream cut off, with Retry',
    render: () =>
      problemPlayer(
        mediaErrorProblem(MEDIA_ERR_NETWORK, 'Sintel.mp4'),
        'Sintel.mp4',
      ),
  },
  {
    component: 'Video player',
    state: 'sound only',
    render: () =>
      problemPlayer(pictureMissingProblem('Sintel.mkv'), 'Sintel.mkv'),
  },
  ...(['reconnecting', 'unavailable'] as const).map((status) => ({
    component: 'Status banner',
    state: status,
    render: () => <StatusBanner message={STATUS_MESSAGES[status]} />,
  })),
  {
    component: 'Confirm dialog',
    state: 'remove',
    render: () => (
      <Button
        onClick={() =>
          void confirmDialog(document.body, {
            message: `Remove ${sampleSummary().name}? Its downloaded files will be deleted.`,
            confirmLabel: 'Remove',
          })
        }
      >
        Open the dialog
      </Button>
    ),
  },
  {
    component: 'Help guide',
    state: 'Help button (opens the guide)',
    render: () => <HelpGuide />,
  },
  {
    component: 'Add form',
    state: 'empty (Add magnet answers 409)',
    render: () => torrentForm({ api: stubApi, onAdded: () => {} }),
  },
  {
    component: 'Torrent list',
    state: 'empty',
    render: () => list([]),
  },
  {
    component: 'Torrent list',
    state: 'several torrents',
    render: () => list([sampleSummary(), pendingMagnet, seeding, failed]),
  },
  {
    component: 'Torrent list',
    state: 'stale (live updates down)',
    render: () => list([sampleSummary(), seeding], true),
  },
  {
    component: 'Watch on TV',
    state: 'DLNA on',
    render: () => tv(['http://192.168.1.20:1234/tv.m3u'], 'stream on studio'),
  },
  {
    component: 'Watch on TV',
    state: 'DLNA turned off',
    render: () =>
      tv(['http://192.168.1.20:1234/tv.m3u'], 'stream on studio', false),
  },
  {
    component: 'Watch on TV',
    state: 'one address, no DLNA (HOST is local)',
    render: () => tv(['http://192.168.1.20:1234/tv.m3u']),
  },
  {
    component: 'Watch on TV',
    state: 'two addresses',
    render: () =>
      tv(['http://192.168.1.20:1234/tv.m3u', 'http://10.0.0.5:1234/tv.m3u']),
  },
  {
    component: 'Watch on TV',
    state: 'no network',
    render: () => tv([]),
  },
  {
    component: 'Settings',
    state: 'limit off',
    render: () =>
      settings({
        diskLimitOn: false,
        diskLimit: 50 * GB,
        dlnaOn: true,
        searchOn: false,
        archiveOn: true,
        postersOn: true,
        diskUsed: 12.4 * GB,
        diskLimitReached: false,
      }),
  },
  {
    component: 'Settings',
    state: 'under the limit',
    render: () =>
      settings({
        diskLimitOn: true,
        diskLimit: 50 * GB,
        dlnaOn: true,
        searchOn: false,
        archiveOn: true,
        postersOn: true,
        diskUsed: 12.4 * GB,
        diskLimitReached: false,
      }),
  },
  {
    component: 'Settings',
    state: 'limit reached',
    render: () =>
      settings({
        diskLimitOn: true,
        diskLimit: 50 * GB,
        dlnaOn: true,
        searchOn: false,
        archiveOn: true,
        postersOn: true,
        diskUsed: 50.2 * GB,
        diskLimitReached: true,
      }),
  },
  {
    component: 'Settings',
    state: 'leftover files',
    render: () =>
      settings(
        {
          diskLimitOn: true,
          diskLimit: 50 * GB,
          dlnaOn: true,
          searchOn: false,
          archiveOn: true,
          postersOn: true,
          diskUsed: 12.4 * GB,
          diskLimitReached: false,
        },
        {
          pending: false,
          leftovers: [
            { name: 'Old Film (2019)', folder: true, bytes: 4.2 * GB },
            { name: 'sample.mkv', folder: false, bytes: 38_000_000 },
          ],
        },
      ),
  },
  {
    component: 'Settings',
    state: 'invalid limit',
    render: () => {
      const element = settings({
        diskLimitOn: true,
        diskLimit: 50 * GB,
        dlnaOn: true,
        searchOn: false,
        archiveOn: true,
        postersOn: true,
        diskUsed: 12.4 * GB,
        diskLimitReached: false,
      });
      const input = element.querySelector<HTMLInputElement>(
        'input[name="diskLimit"]',
      );
      const form = element.querySelector('form');
      if (input && form) {
        input.value = 'lots';
        form.requestSubmit();
      }
      return element;
    },
  },
  // Step 6.4: search in Settings.
  {
    component: 'Poster settings',
    state: 'no TMDB key',
    render: () => posterSetup(POSTERS_STATUS),
  },
  {
    component: 'Poster settings',
    state: 'key saved',
    render: () => posterSetup({ ...POSTERS_STATUS, key: 'saved' }),
  },
  {
    component: 'Poster settings',
    state: 'off',
    render: () => posterSetup({ ...POSTERS_STATUS, on: false }),
  },
  {
    component: 'Search settings',
    state: 'off',
    render: () => searchSetup({ searchOn: false }, PROWLARR_OFF),
  },
  {
    component: 'Search settings',
    state: 'downloading Prowlarr',
    render: () =>
      searchSetup(
        { searchOn: true },
        {
          ...PROWLARR_OFF,
          state: 'installing',
          progress: { received: 41_000_000, total: 98_000_000 },
        },
      ),
  },
  // Step 6.8: only the ticked sites; Choose sites opens every one.
  {
    component: 'Search settings',
    state: 'ticked sites',
    render: () => searchSetup({ searchOn: true }, PROWLARR_RUNNING, SITES),
  },
  {
    component: 'Search settings',
    state: 'no sites ticked',
    render: () =>
      searchSetup({ searchOn: true }, PROWLARR_RUNNING, {
        ...SITES,
        indexers: SITES.indexers.map((row) => ({ ...row, on: false })),
      }),
  },
  {
    component: 'Search settings',
    state: 'sites couldn’t be listed',
    render: () =>
      searchSetup(
        { searchOn: true },
        PROWLARR_RUNNING,
        undefined,
        'Couldn’t list the sites: Prowlarr refused the API key. Trying again…',
      ),
  },
  {
    component: 'Search settings',
    state: 'Prowlarr stopped, Internet Archive off',
    render: () =>
      searchSetup(
        { searchOn: true, archiveOn: false },
        {
          ...PROWLARR_RUNNING,
          state: 'failed',
          error: 'port 9696 and the next 19 are in use',
        },
      ),
  },
  // Step 6.3: the search page and its result tiles.
  {
    component: 'Search result',
    state: 'seeded',
    render: () => resultTile(),
  },
  {
    component: 'Search result',
    state: 'not for Roku, opened',
    render: () => resultTile({ result: SEARCH_RESULTS[1], expanded: true }),
  },
  {
    component: 'Search result',
    state: 'web seeded (Internet Archive)',
    render: () => resultTile({ result: SEARCH_RESULTS[2] }),
  },
  {
    component: 'Search result',
    state: 'already in the list',
    render: () => resultTile({ result: SEARCH_RESULTS[3], added: true }),
  },
  {
    component: 'Search result',
    state: 'no seeders',
    render: () => resultTile({ result: SEARCH_RESULTS[4] }),
  },
  {
    component: 'Search result',
    state: 'adding',
    render: () => resultTile({ adding: true }),
  },
  {
    component: 'Search result',
    state: 'add failed',
    render: () =>
      resultTile({
        error: 'This search result has expired. Search again',
      }),
  },
  // Step 6.9: a film or show with its versions underneath.
  {
    component: 'Search group',
    state: 'film with a poster',
    render: () => group(SEARCH_RESULTS, FILM_POSTER),
  },
  {
    component: 'Search group',
    state: 'every version shown',
    render: () => group(SEARCH_RESULTS, FILM_POSTER, true),
  },
  {
    component: 'Search group',
    state: 'show, poster on its way',
    render: () => group(SHOW_RESULTS.slice(0, 2), null),
  },
  {
    component: 'Search group',
    state: 'film, no TMDB key',
    render: () => group(SEARCH_RESULTS.slice(0, 2), NO_KEY),
  },
  {
    component: 'Search group',
    state: 'posters off',
    render: () => group(SHOW_RESULTS.slice(0, 2), POSTERS_OFF),
  },
  {
    component: 'Search page',
    state: 'empty',
    render: () => searchPageIn({ phase: 'idle' }, {}),
  },
  {
    component: 'Search page',
    state: 'TV with season and episode',
    render: () =>
      searchPageIn(
        { phase: 'idle' },
        { query: 'made up show', kind: 'tv', season: '2', episode: '5' },
      ),
  },
  {
    component: 'Search page',
    state: 'searching',
    render: () => searchPageIn({ phase: 'searching' }),
  },
  {
    component: 'Search page',
    state: 'results, one source failed',
    render: () =>
      searchPageIn(
        {
          phase: 'done',
          query: 'made up film',
          answer: {
            results: SEARCH_RESULTS,
            errors: [{ source: 'Prowlarr', error: 'took too long to answer' }],
          },
        },
        undefined,
        new Map([[FILM.key, FILM_POSTER]]),
      ),
  },
  {
    component: 'Search page',
    state: 'a film, a show and a lone result',
    render: () =>
      searchPageIn(
        {
          phase: 'done',
          query: 'made up',
          answer: {
            results: [...SEARCH_RESULTS, ...SHOW_RESULTS],
            errors: [],
          },
        },
        { query: 'made up' },
        new Map([
          [FILM.key, FILM_POSTER],
          [SHOW.key, SHOW_POSTER],
        ]),
      ),
  },
  {
    component: 'Search page',
    state: 'nothing found',
    render: () =>
      searchPageIn({
        phase: 'done',
        query: 'made up film',
        answer: { results: [], errors: [] },
      }),
  },
  {
    component: 'Search page',
    state: 'search off',
    render: () =>
      searchPageIn({
        phase: 'off',
        message: 'Search is off. Turn it on in Settings',
      }),
  },
];
