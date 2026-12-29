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
  // How long a call given no signal of its own waits (REQUEST_TIMEOUT_MS).
  timeoutMs?: number;
}

// A call with no signal of its own, such as listing the sites, gives up
// after this, so a frozen Prowlarr (step 6.6) can't hang the page. Searches,
// adds and site tests pass their own, longer signals.
export const REQUEST_TIMEOUT_MS = 15_000;

export class ProwlarrError extends Error {}

// Prowlarr wouldn't add an indexer, e.g. because the site didn't answer its
// test. The message is Prowlarr's own.
export class IndexerRefused extends ProwlarrError {}

// An indexer, or the schema to add one, as /api/v1/indexer answers. Only the
// fields stream reads are named; the rest are sent back as they came.
export interface ProwlarrIndexer {
  id?: number;
  name?: string;
  definitionName?: string;
  description?: string;
  language?: string;
  enable?: boolean;
  privacy?: string;
  protocol?: string;
  indexerUrls?: string[];
  status?: { disabledTill?: string | null } | null;
  [field: string]: unknown;
}

interface ValidationFailure {
  errorMessage?: unknown;
  isWarning?: unknown;
}

function indexerList(body: unknown): ProwlarrIndexer[] {
  if (!Array.isArray(body)) {
    throw new ProwlarrError('Prowlarr sent something that is not a list');
  }
  return body.filter(
    (item): item is ProwlarrIndexer =>
      typeof item === 'object' &&
      item !== null &&
      typeof item.definitionName === 'string',
  );
}

async function validationFailures(
  res: Response,
): Promise<ValidationFailure[] | null> {
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as unknown;
  return Array.isArray(body) ? (body as ValidationFailure[]) : null;
}

function failureText(failures: readonly ValidationFailure[]): string {
  const text = failures
    .map((failure) =>
      typeof failure?.errorMessage === 'string' ? failure.errorMessage : '',
    )
    .filter(Boolean)
    .join(' ');
  return (text || 'Prowlarr refused the site').slice(0, 300);
}

// Searches Prowlarr and turns a result into a magnet link or .torrent.
export class Prowlarr {
  readonly origin: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor({
    url,
    apiKey,
    fetch: fetchImpl = fetch,
    timeoutMs = REQUEST_TIMEOUT_MS,
  }: ProwlarrOptions) {
    this.origin = new URL(url).origin;
    this.#apiKey = apiKey;
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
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

  // Step 6.4: Prowlarr's public torrent indexers as it can add them, from
  // its per-indexer schema (about 520 definitions in all).
  async indexerSchemas(signal?: AbortSignal): Promise<ProwlarrIndexer[]> {
    return indexerList(await this.#json('/api/v1/indexer/schema', { signal }));
  }

  // The indexers added so far, which every search asks.
  async indexers(signal?: AbortSignal): Promise<ProwlarrIndexer[]> {
    return indexerList(await this.#json('/api/v1/indexer', { signal }));
  }

  // Adds an indexer from its schema. Prowlarr tests the site first and
  // refuses one that doesn't answer, e.g. behind Cloudflare; a refusal for
  // warnings only is sent again with forceSave, as Prowlarr's own page
  // offers. Answers the new indexer's id.
  async addIndexer(
    schema: ProwlarrIndexer,
    signal?: AbortSignal,
  ): Promise<number> {
    const { id: _id, status: _status, ...rest } = schema;
    const body = {
      ...rest,
      enable: true,
      appProfileId: await this.#appProfileId(signal),
      priority: 25,
    };
    for (const force of [false, true]) {
      const path = force ? '/api/v1/indexer?forceSave=true' : '/api/v1/indexer';
      const res = await this.#request(new URL(path, this.origin), signal, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const added = (await res.json().catch(() => null)) as {
          id?: unknown;
        } | null;
        if (typeof added?.id !== 'number') {
          throw new ProwlarrError('Prowlarr added the site but sent no id');
        }
        return added.id;
      }
      const failures = await validationFailures(res);
      if (res.status !== 400 || failures === null) {
        throw new ProwlarrError(await errorOf(res));
      }
      const errors = failures.filter((failure) => !failure.isWarning);
      if (errors.length > 0 || force) {
        throw new IndexerRefused(
          failureText(errors.length ? errors : failures),
        );
      }
    }
    throw new ProwlarrError('Prowlarr refused the site');
  }

  async deleteIndexer(id: number, signal?: AbortSignal): Promise<void> {
    const res = await this.#request(
      new URL(`/api/v1/indexer/${id}`, this.origin),
      signal,
      { method: 'DELETE' },
    );
    // Already gone counts as done.
    if (!res.ok && res.status !== 404) {
      throw new ProwlarrError(await errorOf(res));
    }
    void res.body?.cancel();
  }

  // Tests every added indexer. Answers each one's id and why it failed, or
  // null if it answered. Prowlarr says 400 when any failed.
  async testIndexers(
    signal?: AbortSignal,
  ): Promise<Map<number, string | null>> {
    const res = await this.#request(
      new URL('/api/v1/indexer/testall', this.origin),
      signal,
      { method: 'POST' },
    );
    if (!res.ok && res.status !== 400) {
      throw new ProwlarrError(await errorOf(res));
    }
    const body = (await res.json().catch(() => null)) as unknown;
    if (!Array.isArray(body)) {
      throw new ProwlarrError('Prowlarr sent something that is not a list');
    }
    const results = new Map<number, string | null>();
    for (const item of body as {
      id?: unknown;
      validationFailures?: unknown;
    }[]) {
      if (typeof item?.id !== 'number') continue;
      const failures = Array.isArray(item.validationFailures)
        ? (item.validationFailures as ValidationFailure[]).filter(
            (failure) => !failure?.isWarning,
          )
        : [];
      results.set(item.id, failures.length ? failureText(failures) : null);
    }
    return results;
  }

  // Prowlarr makes one app profile, "Standard", on its first start; an
  // indexer must name one.
  async #appProfileId(signal?: AbortSignal): Promise<number> {
    const body = await this.#json('/api/v1/appprofile', { signal });
    const ids = Array.isArray(body)
      ? body
          .map((profile: { id?: unknown }) => profile?.id)
          .filter((id): id is number => typeof id === 'number')
      : [];
    return ids.length ? Math.min(...ids) : 1;
  }

  async #json(path: string, { signal }: { signal?: AbortSignal }) {
    const res = await this.#request(new URL(path, this.origin), signal);
    if (!res.ok) throw new ProwlarrError(await errorOf(res));
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new ProwlarrError('Prowlarr sent something that is not JSON');
    }
  }

  #request(
    url: URL,
    given?: AbortSignal,
    init: { method?: string; body?: string } = {},
  ): Promise<Response> {
    const signal = given ?? AbortSignal.timeout(this.#timeoutMs);
    return this.#fetch(url, {
      ...init,
      headers: {
        'X-Api-Key': this.#apiKey,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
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
