import type { FilePieces } from '../../server/file-pieces.js';
import type { IndexerRow, IndexersInfo } from '../../server/indexers.js';
import type { LeftoversInfo } from '../../server/leftovers.js';
import type { MediaFolderInfo } from '../../server/media-folder.js';
import type {
  PosterAnswer,
  PosterQuery,
  PostersStatus,
} from '../../server/posters.js';
import type { SearchQuery } from '../../server/prowlarr.js';
import type { ProwlarrStatus } from '../../server/prowlarr-runner.js';
import type { SearchAnswer } from '../../server/search.js';
import type { Settings } from '../../server/settings.js';
import type { SettingsInfo } from '../../server/settings-api.js';
import type {
  TorrentDetail,
  TorrentSummary,
} from '../../server/torrents-api.js';
import type { TvInfo } from '../../server/tv-playlist.js';

// A non-2xx answer. `message` is the server's own {"error": "..."} text, which
// is written for people, so the UI shows it as is.
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface Api {
  listTorrents(): Promise<TorrentSummary[]>;
  getTorrent(infoHash: string): Promise<TorrentDetail>;
  addMagnet(magnet: string): Promise<TorrentSummary>;
  // Sent as the raw body; the server takes no multipart (Decision #14).
  addTorrentFile(file: Blob): Promise<TorrentSummary>;
  removeTorrent(infoHash: string): Promise<void>;
  // Which parts of a file are on disk (step 3.8), for the seek bar (3.9).
  getPieces(infoHash: string, index: number): Promise<FilePieces>;
  // Starts downloading another video and its subtitles (Decision #18).
  selectFile(infoHash: string, index: number): Promise<void>;
  // Stops and restarts a torrent's transfers, keeping its data.
  pauseTorrent(infoHash: string): Promise<void>;
  resumeTorrent(infoHash: string): Promise<void>;
  // The TV playlist's address on each LAN address (step 3.11).
  getTv(): Promise<TvInfo>;
  // The settings and the disk usage they limit (Decision #36). Saving takes
  // the keys to change and answers like getSettings().
  getSettings(): Promise<SettingsInfo>;
  saveSettings(settings: Partial<Settings>): Promise<SettingsInfo>;
  // Files in DOWNLOAD_DIR no torrent owns, and deleting one (Decision #38).
  getLeftovers(): Promise<LeftoversInfo>;
  deleteLeftover(name: string): Promise<void>;
  // Step 5.3: the videos in the server's MEDIA_DIR, if it has one.
  getMediaFolder(): Promise<MediaFolderInfo>;
  // Step 6.3: every search source at once (Decision #44), and adding a
  // result by the id the server gave it (Decision #46). A 503 means no
  // source can search now; its message says why.
  search(query: SearchQuery): Promise<SearchAnswer>;
  addSearchResult(id: string): Promise<TorrentSummary>;
  // Step 6.4: the Prowlarr stream runs for search, the sites it searches
  // and the Remove button, for Settings.
  getProwlarr(): Promise<ProwlarrStatus>;
  removeProwlarr(): Promise<ProwlarrStatus>;
  getIndexers(): Promise<IndexersInfo>;
  // Ticking waits for Prowlarr's test of the site, up to about 2 minutes.
  setIndexer(name: string, on: boolean): Promise<IndexerRow>;
  checkIndexers(): Promise<IndexersInfo>;
  // Step 6.9: a film's or show's poster for the Search page, and the TMDB
  // key in Settings, which can be saved or removed but never read back.
  getPoster(query: PosterQuery): Promise<PosterAnswer>;
  getPosters(): Promise<PostersStatus>;
  savePosterKey(key: string): Promise<PostersStatus>;
  removePosterKey(): Promise<PostersStatus>;
}

// GET /api/search/poster's query string.
export function posterParams({ kind, title, year }: PosterQuery): string {
  const params = new URLSearchParams({ kind, title });
  if (year !== null) params.set('year', String(year));
  return params.toString();
}

// GET /api/search's query string; season and episode only go with TV.
export function searchParams({
  query,
  kind,
  season,
  episode,
}: SearchQuery): string {
  const params = new URLSearchParams({ q: query, kind });
  if (kind === 'tv' && season !== null) params.set('season', String(season));
  if (kind === 'tv' && episode !== null) {
    params.set('episode', String(episode));
  }
  return params.toString();
}

// URLs the <video> and <track> elements load themselves.
export function streamUrl(infoHash: string, index: number): string {
  return `/api/torrents/${infoHash}/files/${index}/stream`;
}

export function subtitlesUrl(infoHash: string, index: number): string {
  return `/api/torrents/${infoHash}/files/${index}/subtitles.vtt`;
}

// A file of the media folder (step 5.3), by its id.
export function mediaStreamUrl(id: string): string {
  return `/api/media/files/${id}/stream`;
}

export function mediaSubtitlesUrl(id: string): string {
  return `/api/media/files/${id}/subtitles.vtt`;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function errorFrom(res: Response): Promise<ApiError> {
  let message = `The server answered ${res.status} ${res.statusText}`.trim();
  try {
    const body: unknown = await res.json();
    if (
      body &&
      typeof body === 'object' &&
      typeof (body as { error?: unknown }).error === 'string'
    ) {
      message = (body as { error: string }).error;
    }
  } catch {
    // Not JSON, e.g. a proxy's error page; keep the status line.
  }
  return new ApiError(res.status, message);
}

// `fetchFn` is passed in so tests can stub the server.
export function createApi(
  fetchFn: Fetch = (input, init) => fetch(input, init),
  base = '/api/torrents',
  tvUrl = '/api/tv',
  settingsUrl = '/api/settings',
  leftoversUrl = '/api/leftovers',
  mediaUrl = '/api/media',
  searchUrl = '/api/search',
  prowlarrUrl = '/api/prowlarr',
  postersUrl = '/api/posters',
): Api {
  async function request(path: string, init?: RequestInit): Promise<Response> {
    return send(`${base}${path}`, init);
  }

  async function send(url: string, init?: RequestInit): Promise<Response> {
    const res = await fetchFn(url, init);
    if (!res.ok) throw await errorFrom(res);
    return res;
  }

  return {
    async listTorrents() {
      return (await request('')).json();
    },
    async getTorrent(infoHash) {
      return (await request(`/${encodeURIComponent(infoHash)}`)).json();
    },
    async getPieces(infoHash, index) {
      return (
        await request(`/${encodeURIComponent(infoHash)}/files/${index}/pieces`)
      ).json();
    },
    async addMagnet(magnet) {
      const res = await request('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ magnet }),
      });
      return res.json();
    },
    async addTorrentFile(file) {
      const res = await request('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-bittorrent' },
        body: file,
      });
      return res.json();
    },
    async removeTorrent(infoHash) {
      await request(`/${encodeURIComponent(infoHash)}`, { method: 'DELETE' });
    },
    async selectFile(infoHash, index) {
      await request(`/${encodeURIComponent(infoHash)}/files/${index}/select`, {
        method: 'POST',
      });
    },
    async pauseTorrent(infoHash) {
      await request(`/${encodeURIComponent(infoHash)}/pause`, {
        method: 'POST',
      });
    },
    async resumeTorrent(infoHash) {
      await request(`/${encodeURIComponent(infoHash)}/resume`, {
        method: 'POST',
      });
    },
    async getTv() {
      return (await send(tvUrl)).json();
    },
    async getSettings() {
      return (await send(settingsUrl)).json();
    },
    async saveSettings(settings) {
      const res = await send(settingsUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      return res.json();
    },
    async getLeftovers() {
      return (await send(leftoversUrl)).json();
    },
    async deleteLeftover(name) {
      await send(`${leftoversUrl}/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
    },
    async getMediaFolder() {
      return (await send(mediaUrl)).json();
    },
    async search(query) {
      return (await send(`${searchUrl}?${searchParams(query)}`)).json();
    },
    async addSearchResult(id) {
      const res = await send(`${searchUrl}/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      return res.json();
    },
    async getProwlarr() {
      return (await send(prowlarrUrl)).json();
    },
    async removeProwlarr() {
      return (await send(prowlarrUrl, { method: 'DELETE' })).json();
    },
    async getIndexers() {
      return (await send(`${prowlarrUrl}/indexers`)).json();
    },
    async setIndexer(name, on) {
      const res = await send(
        `${prowlarrUrl}/indexers/${encodeURIComponent(name)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ on }),
        },
      );
      return res.json();
    },
    async checkIndexers() {
      return (
        await send(`${prowlarrUrl}/indexers/check`, { method: 'POST' })
      ).json();
    },
    async getPoster(query) {
      return (await send(`${searchUrl}/poster?${posterParams(query)}`)).json();
    },
    async getPosters() {
      return (await send(postersUrl)).json();
    },
    async savePosterKey(key) {
      const res = await send(`${postersUrl}/key`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      return res.json();
    },
    async removePosterKey() {
      return (await send(`${postersUrl}/key`, { method: 'DELETE' })).json();
    },
  };
}
