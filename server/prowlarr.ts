import { MAX_TORRENT_FILE_BYTES } from './torrents-api.js';

// Step 6.1: the client for the Prowlarr that stream runs on 127.0.0.1
// (Decision #45). Only its search API is used: GET /api/v1/search, which
// asks every enabled indexer and answers one JSON list. Its API key and the
// links it returns stay on the server (Decision #46).

// What the search API answers per release. Only the fields stream reads;
// every one but title can be missing, depending on the indexer.
export interface ProwlarrRelease {
  guid?: string;
  title?: string;
  size?: number;
  seeders?: number;
  leechers?: number;
  publishDate?: string;
  indexer?: string;
  indexerId?: number;
  infoHash?: string;
  magnetUrl?: string;
  downloadUrl?: string;
  protocol?: string;
  categories?: { id?: number; name?: string }[];
}

export type SearchKind = 'any' | 'film' | 'tv';

export interface SearchQuery {
  query: string;
  kind: SearchKind;
  // Only for kind 'tv'.
  season: number | null;
  episode: number | null;
}

// Newznab's top-level categories, which every indexer maps its own onto.
const MOVIES = 2000;
const TV = 5000;

// What a magnet link or a .torrent from Prowlarr resolves to: the input
// POST /api/torrents takes.
export type TorrentInput = string | Uint8Array;

export interface ProwlarrOptions {
  // Where Prowlarr listens, e.g. http://127.0.0.1:9696. Only stream sets it.
  url: string;
  apiKey: string;
  // Tests pass a fake.
  fetch?: typeof fetch;
}

export class ProwlarrError extends Error {}

// Searches Prowlarr and turns a result into a magnet link or .torrent.
export class Prowlarr {
  readonly origin: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;

  constructor({ url, apiKey, fetch: fetchImpl = fetch }: ProwlarrOptions) {
    this.origin = new URL(url).origin;
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
  }

  // The search URL for a query. Season and episode go in the query as
  // Prowlarr's {season:N}{episode:N} tokens, which it reads only for a TV
  // search. Braces typed by the user are dropped so they can't add tokens.
  searchUrl(search: SearchQuery): URL {
    const url = new URL('/api/v1/search', this.origin);
    let query = search.query.replace(/[{}]/g, ' ').replace(/\s+/g, ' ').trim();
    if (search.kind === 'tv') {
      if (search.season !== null) query += ` {season:${search.season}}`;
      if (search.episode !== null) query += ` {episode:${search.episode}}`;
    }
    url.searchParams.set('query', query);
    url.searchParams.set(
      'type',
      { any: 'search', film: 'movie', tv: 'tvsearch' }[search.kind],
    );
    if (search.kind === 'film') {
      url.searchParams.append('categories', String(MOVIES));
    }
    if (search.kind === 'tv') url.searchParams.append('categories', String(TV));
    return url;
  }

  async search(
    search: SearchQuery,
    signal?: AbortSignal,
  ): Promise<ProwlarrRelease[]> {
    const res = await this.#request(this.searchUrl(search), signal);
    if (!res.ok) throw new ProwlarrError(await errorOf(res));
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ProwlarrError('Prowlarr sent something that is not JSON');
    }
    if (!Array.isArray(body)) {
      throw new ProwlarrError('Prowlarr sent something that is not a list');
    }
    return body.filter(
      (release): release is ProwlarrRelease =>
        typeof release === 'object' &&
        release !== null &&
        typeof release.title === 'string' &&
        // Prowlarr can also search Usenet indexers; stream can't add those.
        (release.protocol === undefined || release.protocol === 'torrent'),
    );
  }

  // Decision #46: a magnet link straight from the result, or else Prowlarr's
  // own download link, which answers a .torrent or redirects to a magnet.
  // Only links on Prowlarr's own address are followed, and a redirect only
  // to a magnet. Failing that, a magnet built from the info hash, which
  // finds peers over the DHT without the indexer's trackers.
  async torrentOf(
    release: ProwlarrRelease,
    signal?: AbortSignal,
  ): Promise<TorrentInput> {
    // Some indexers (TorrentsCSV in the 6.0 recording) put the magnet in
    // guid and send no link.
    for (const value of [release.magnetUrl, release.guid]) {
      if (isMagnet(value)) return value;
    }
    for (const link of [release.magnetUrl, release.downloadUrl]) {
      const url = this.#ownUrl(link);
      if (!url) continue;
      const found = await this.#follow(url, signal);
      if (found) return found;
    }
    const fallback = magnetFromHash(release);
    if (fallback) return fallback;
    throw new ProwlarrError(
      'Prowlarr gave no magnet link or .torrent for this result',
    );
  }

  #request(url: URL, signal?: AbortSignal): Promise<Response> {
    return this.#fetch(url, {
      headers: { 'X-Api-Key': this.#apiKey, Accept: 'application/json' },
      redirect: 'manual',
      signal,
    }).catch((err: unknown) => {
      if (signal?.aborted) throw err;
      throw new ProwlarrError('Prowlarr is not answering', { cause: err });
    });
  }

  // A link that points at this Prowlarr, or null for anything else.
  #ownUrl(link: string | undefined): URL | null {
    if (!link) return null;
    try {
      const url = new URL(link);
      return url.origin === this.origin ? url : null;
    } catch {
      return null;
    }
  }

  async #follow(url: URL, signal?: AbortSignal): Promise<TorrentInput | null> {
    const res = await this.#request(url, signal);
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      void res.body?.cancel();
      return isMagnet(location) ? location : null;
    }
    if (!res.ok) {
      void res.body?.cancel();
      return null;
    }
    return readTorrentFile(res);
  }
}

function isMagnet(value: unknown): value is string {
  return typeof value === 'string' && /^magnet:\?/i.test(value);
}

const INFO_HASH = /^([0-9a-f]{40}|[a-z2-7]{32})$/i;

export function magnetFromHash(release: ProwlarrRelease): string | null {
  const hash = release.infoHash?.trim();
  if (!hash || !INFO_HASH.test(hash)) return null;
  const params = new URLSearchParams({ xt: `urn:btih:${hash.toLowerCase()}` });
  if (release.title) params.set('dn', release.title);
  // URLSearchParams escapes the colons, which magnet readers accept, but
  // keep xt readable as every magnet link writes it.
  return `magnet:?${params.toString().replace(/^xt=urn%3Abtih%3A/, 'xt=urn:btih:')}`;
}

// The body as a .torrent, read up to the same cap as an upload.
export async function readTorrentFile(
  res: Response,
): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_TORRENT_FILE_BYTES || !res.body) {
    void res.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_TORRENT_FILE_BYTES) {
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  // A torrent file is a bencoded dictionary, so it starts with "d".
  const bytes = Buffer.concat(chunks);
  return bytes[0] === 0x64 ? bytes : null;
}

// Prowlarr's error for a failed request, in a line for the Search page.
async function errorOf(res: Response): Promise<string> {
  if (res.status === 401) return 'Prowlarr refused the API key';
  let detail = '';
  try {
    const body = (await res.json()) as { message?: unknown };
    if (typeof body?.message === 'string') detail = `: ${body.message}`;
  } catch {
    // Not JSON; the status says enough.
  }
  return `Prowlarr answered ${res.status}${detail}`.slice(0, 300);
}
