import { readTorrentFile, type SearchQuery } from './prowlarr.js';
import type { SearchSource, SourceHit } from './search.js';

// Step 6.1a: the Internet Archive as a search source of stream's own
// (Decision #44). archive.org answered Prowlarr's requests with 429 or let
// them stall in the 6.0 trial, so stream asks its public search API
// (advancedsearch.php) itself, with its own user agent. Only videos that
// have a torrent are asked for. Adding fetches the item's .torrent from
// archive.org and nowhere else (Decision #46).

export const ARCHIVE_ORIGIN = 'https://archive.org';
export const ARCHIVE_NAME = 'Internet Archive';
// archive.org asks API users to say who they are; this is not a browser's.
export const USER_AGENT = 'stream/0.1 (self-hosted torrent streamer)';
// Results asked for per search. The Search page shows tiles, not pages.
export const ARCHIVE_ROWS = 50;
// Redirects followed for a .torrent: archive.org/download/... answers 302 to
// the data node that holds the item (iaNNNNNN.us.archive.org).
const MAX_REDIRECTS = 3;

// archive.org's item names: letters, digits, '.', '-' and '_'.
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const INFO_HASH = /^[0-9a-f]{40}$/i;

// One row of advancedsearch.php's answer, with the fields asked for in fl[].
// Any field can be missing, and archive.org sends some as lists.
export interface ArchiveDoc {
  identifier?: unknown;
  title?: unknown;
  item_size?: unknown;
  publicdate?: unknown;
  btih?: unknown;
  downloads?: unknown;
}

export class ArchiveError extends Error {}

export interface InternetArchiveOptions {
  // Tests pass a fake.
  fetch?: typeof fetch;
}

// Words for the title:(...) part of the query. Lucene's special characters
// become spaces, and words are lower-cased so "AND", "OR" and "NOT" typed by
// the user stay words rather than operators.
export function titleWords(query: string): string[] {
  return query
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function text(value: unknown): string | null {
  const one = first(value);
  return typeof one === 'string' && one.trim() ? one.trim() : null;
}

function bytes(value: unknown): number | null {
  const one = first(value);
  const number = typeof one === 'string' ? Number(one) : one;
  return typeof number === 'number' && Number.isFinite(number) && number >= 0
    ? Math.round(number)
    : null;
}

function isoDate(value: unknown): string | null {
  const one = text(value);
  if (!one) return null;
  const time = Date.parse(one);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

// An address on archive.org itself or one of its data nodes, over https.
export function isArchiveUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    (url.hostname === 'archive.org' || url.hostname.endsWith('.archive.org'))
  );
}

export class InternetArchive {
  readonly #fetch: typeof fetch;

  constructor({ fetch: fetchImpl = fetch }: InternetArchiveOptions = {}) {
    this.#fetch = fetchImpl;
  }

  // The search URL, or null when nothing searchable is left of the query.
  // Films and TV are both in mediatype "movies" on archive.org; season and
  // episode aren't recorded there, so a TV search only uses the words.
  searchUrl(search: SearchQuery): URL | null {
    const words = titleWords(search.query);
    if (words.length === 0) return null;
    const url = new URL('/advancedsearch.php', ARCHIVE_ORIGIN);
    url.searchParams.set(
      'q',
      `title:(${words.join(' AND ')}) AND mediatype:(movies) AND format:("Archive BitTorrent")`,
    );
    for (const field of [
      'identifier',
      'title',
      'item_size',
      'publicdate',
      'btih',
      'downloads',
    ]) {
      url.searchParams.append('fl[]', field);
    }
    // Most watched first: archive.org has many uploads of the same film.
    url.searchParams.append('sort[]', 'downloads desc');
    url.searchParams.set('rows', String(ARCHIVE_ROWS));
    url.searchParams.set('page', '1');
    url.searchParams.set('output', 'json');
    return url;
  }

  async search(
    search: SearchQuery,
    signal?: AbortSignal,
  ): Promise<SourceHit[]> {
    const url = this.searchUrl(search);
    if (!url) return [];
    const res = await this.#request(url, signal);
    if (!res.ok) {
      void res.body?.cancel();
      throw new ArchiveError(statusMessage(res.status));
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ArchiveError('archive.org sent something that is not JSON');
    }
    const docs = (body as { response?: { docs?: unknown } } | null)?.response
      ?.docs;
    if (!Array.isArray(docs)) {
      throw new ArchiveError('archive.org sent no list of results');
    }
    return docs.flatMap((doc: ArchiveDoc) => {
      const hit = this.hit(doc);
      return hit ? [hit] : [];
    });
  }

  // A row as a hit, or null when it has no usable identifier.
  hit(doc: ArchiveDoc): SourceHit | null {
    const identifier = text(doc?.identifier);
    if (!identifier || !IDENTIFIER.test(identifier)) return null;
    const hash = text(doc.btih) ?? '';
    return {
      title: text(doc.title) ?? identifier,
      size: bytes(doc.item_size),
      // Its torrents download from archive.org's web seeds, so a count of
      // peers says nothing about whether one will start.
      seeders: null,
      leechers: null,
      webSeeded: true,
      published: isoDate(doc.publicdate),
      indexer: null,
      infoHash: INFO_HASH.test(hash) ? hash.toLowerCase() : null,
      torrent: (signal) => this.torrentOf(identifier, signal),
    };
  }

  // The item's own .torrent, which lists archive.org's web seeds. A magnet
  // built from the info hash would have neither those nor peers, so there
  // is no fallback.
  async torrentOf(
    identifier: string,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    if (!IDENTIFIER.test(identifier)) {
      throw new ArchiveError('Not an Internet Archive item');
    }
    let url = new URL(
      `/download/${identifier}/${identifier}_archive.torrent`,
      ARCHIVE_ORIGIN,
    );
    for (let hop = 0; ; hop++) {
      const res = await this.#request(url, signal);
      if (res.status >= 300 && res.status < 400) {
        void res.body?.cancel();
        const location = res.headers.get('location');
        let next: URL | null = null;
        try {
          next = location ? new URL(location, url) : null;
        } catch {
          next = null;
        }
        if (!next || !isArchiveUrl(next) || hop >= MAX_REDIRECTS) {
          throw new ArchiveError('archive.org sent the torrent somewhere else');
        }
        url = next;
        continue;
      }
      if (!res.ok) {
        void res.body?.cancel();
        throw new ArchiveError(
          res.status === 404
            ? 'archive.org has no torrent for this item'
            : statusMessage(res.status),
        );
      }
      const torrent = await readTorrentFile(res);
      if (!torrent) {
        throw new ArchiveError(
          'archive.org sent something that is not a torrent',
        );
      }
      return torrent;
    }
  }

  #request(url: URL, signal?: AbortSignal): Promise<Response> {
    return this.#fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'manual',
      signal,
    }).catch((err: unknown) => {
      if (signal?.aborted) throw err;
      throw new ArchiveError('archive.org is not answering', { cause: err });
    });
  }
}

function statusMessage(status: number): string {
  if (status === 429) return 'archive.org is busy. Try again in a minute';
  if (status >= 500) return `archive.org is having trouble (${status})`;
  return `archive.org answered ${status}`;
}

export interface ArchiveSourceOptions {
  archive?: InternetArchive;
  // Step 6.4 turns it on and off in Settings; until then it is always on.
  on?: () => boolean;
}

export function internetArchiveSource({
  archive = new InternetArchive(),
  on = () => true,
}: ArchiveSourceOptions = {}): SearchSource {
  return {
    name: ARCHIVE_NAME,
    unavailable: () =>
      on() ? null : 'The Internet Archive is off. Turn it on in Settings',
    search: (query, signal) => archive.search(query, signal),
  };
}
