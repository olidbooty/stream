import type { SearchWork } from '../../server/search.js';
import type { TrackFacts } from '../../server/torrent-inspect.js';
import type {
  TorrentDetail,
  TorrentInspection,
  TorrentSummary,
} from '../../server/torrents-api.js';
import type { Result } from './search-text.js';

// Made-up torrents for tests (and the 2.7 component gallery), shaped like
// the server's answers. Never imported by main.ts.

export const SAMPLE_HASH = '08ada5a7a6183aae1e09d831df6748d566095a10';

export function sampleSummary(
  overrides: Partial<TorrentSummary> = {},
): TorrentSummary {
  return {
    infoHash: SAMPLE_HASH,
    name: 'Sintel',
    magnetURI: `magnet:?xt=urn:btih:${SAMPLE_HASH}&dn=Sintel`,
    hasMetadata: true,
    ready: true,
    // Sintel.mp4 and its subtitles are downloading; the extras aren't.
    length: 231_243_404,
    selectedLength: 129_243_404,
    progress: 0.42,
    mainFile: 1,
    numPeers: 7,
    downloadSpeed: 1_250_000,
    uploadSpeed: 64_000,
    state: 'downloading',
    errorMessage: null,
    inspection: sampleInspection(),
    ...overrides,
  };
}

// Step 4.6: what Sintel.mp4's header says.
export function sampleInspection(
  overrides: Partial<TorrentInspection> = {},
): TorrentInspection {
  return {
    warnings: [],
    mainVideos: 1,
    video: {
      index: 1,
      check: 'done',
      duration: 888,
      tracks: [
        sampleTrack({
          type: 'video',
          codec: 'h264',
          profile: 'High',
          width: 1920,
          height: 818,
        }),
        sampleTrack({
          type: 'audio',
          codec: 'aac',
          channels: 2,
          language: 'eng',
        }),
      ],
    },
    ...overrides,
  };
}

export function sampleTrack(overrides: Partial<TrackFacts> = {}): TrackFacts {
  return {
    type: 'audio',
    codec: 'aac',
    profile: null,
    width: null,
    height: null,
    channels: null,
    language: null,
    title: null,
    default: true,
    forced: false,
    ...overrides,
  };
}

export function sampleDetail(
  overrides: Partial<TorrentDetail> = {},
): TorrentDetail {
  return {
    ...sampleSummary(),
    files: [
      {
        index: 0,
        name: 'Sintel.de.srt',
        path: 'Sintel/Sintel.de.srt',
        length: 1_652,
        selected: true,
        media: 'subtitle',
        sample: false,
        episode: null,
        subtitles: [],
        roku: [],
        next: null,
      },
      {
        index: 1,
        name: 'Sintel.mp4',
        path: 'Sintel/Sintel.mp4',
        length: 129_241_752,
        selected: true,
        media: 'video',
        sample: false,
        episode: null,
        subtitles: [{ index: 0, language: 'de' }],
        roku: [],
        next: null,
      },
      {
        index: 2,
        name: 'Sintel.mkv',
        path: 'Sintel/Extras/Sintel.mkv',
        length: 98_000_000,
        selected: false,
        media: 'video-may-not-play',
        sample: false,
        episode: null,
        subtitles: [],
        roku: ['HEVC video'],
        next: null,
      },
      {
        index: 3,
        name: 'sample.mp4',
        path: 'Sintel/Sample/sample.mp4',
        length: 4_000_000,
        selected: false,
        media: 'video',
        sample: true,
        episode: null,
        subtitles: [],
        roku: [],
        next: null,
      },
    ],
    videos: [1, 2, 3],
    ...overrides,
  };
}

// Step 6.3: the time the sample results' ages are counted from, so the
// gallery's screenshots don't change from day to day.
export const SAMPLE_NOW = Date.parse('2026-12-28T12:00:00Z');

// Step 6.9: a result's film or show, as the server reads it from the name.
export function sampleWork(
  kind: SearchWork['kind'],
  title: string,
  year: number | null,
  season: number | null = null,
): SearchWork {
  const titleKey = `${kind}:${title.toLowerCase()}`;
  return {
    kind,
    title,
    year,
    season,
    episode: null,
    key: year === null ? titleKey : `${titleKey}:${year}`,
    titleKey,
  };
}

// One search result as GET /api/search answers it.
export function sampleResult(overrides: Partial<Result> = {}): Result {
  return {
    id: 'r1',
    title: 'Made.Up.Film.2026.1080p.WEB-DL.x264-GRP',
    size: 2_400_000_000,
    seeders: 152,
    leechers: 31,
    webSeeded: false,
    published: '2026-12-25T09:00:00Z',
    source: 'Prowlarr',
    indexer: 'Some Indexer',
    infoHash: 'a'.repeat(40),
    added: false,
    roku: [],
    work: null,
    ...overrides,
  };
}
