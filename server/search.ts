import { randomBytes } from 'node:crypto';
import type {
  Prowlarr,
  ProwlarrRelease,
  SearchQuery,
  TorrentInput,
} from './prowlarr.js';
import { parseRelease, type Work, workKey } from './release-name.js';
import { rokuIssuesFromName } from './roku.js';

// Step 6.1: one search asks every source at once and merges what they find
// (Decision #44): Prowlarr, and the Internet Archive (6.1a,
// server/internet-archive.ts). The page only ever gets a short-lived id per result, never a
// link, and adds a result by that id (Decision #46).

// One result as GET /api/search answers it.
export interface SearchResult {
  // Server-issued, valid for RESULT_TTL_MS; POST /api/search/add takes it.
  id: string;
  title: string;
  // Bytes; null when the source didn't say.
  size: number | null;
  seeders: number | null;
  leechers: number | null;
  // Step 6.1a: downloads from web seeds (the Internet Archive's), so a null
  // seeder count doesn't mean it is dead.
  webSeeded: boolean;
  // ISO 8601; null when the source didn't say.
  published: string | null;
  // The source, e.g. "Prowlarr", and for Prowlarr the indexer it came from.
  source: string;
  indexer: string | null;
  // Lower-case hex, or null when the source sent none.
  infoHash: string | null;
  // True when a torrent with this info hash is in the list already.
  added: boolean;
  // Step 6.3: what a Roku probably can't play, guessed from the name like a
  // file's (4.2c), e.g. ["HEVC video"]. Empty when the name says nothing.
  roku: string[];
  // Step 6.9: the film or show the name is a version of, which the Search
  // page groups by and finds a poster for; null when the name doesn't read
  // as one.
  work: SearchWork | null;
}

// A result's film or show, with what the page groups it by: key, and
// titleKey, the same without the year, so a name with no year can join the
// group of the same title.
export interface SearchWork extends Work {
  key: string;
  titleKey: string;
}

export function searchWork(title: string, plain: boolean): SearchWork | null {
  const work = parseRelease(title, { plain });
  return work
    ? {
        ...work,
        key: workKey(work),
        titleKey: workKey({ ...work, year: null }),
      }
    : null;
}

// What a source finds, before the server gives it an id.
export interface SourceHit {
  title: string;
  size: number | null;
  seeders: number | null;
  leechers: number | null;
  webSeeded?: boolean;
  published: string | null;
  indexer: string | null;
  infoHash: string | null;
  // Turns the hit into a magnet link or .torrent when it is added.
  torrent: (signal: AbortSignal) => Promise<TorrentInput>;
}

export interface SearchSource {
  name: string;
  // Why it can't search now (e.g. "Search is starting"), or null when it can.
  unavailable: () => string | null;
  search: (query: SearchQuery, signal: AbortSignal) => Promise<SourceHit[]>;
}

// Results are kept this long after a search so the page can add one.
export const RESULT_TTL_MS = 30 * 60 * 1000;
// Each source gets this long to answer; the rest are shown without it.
export const SOURCE_TIMEOUT_MS = 15_000;
// So a page that searches all day can't fill memory. A search keeps at most
// MAX_RESULTS_PER_SOURCE per source.
export const MAX_KEPT_RESULTS = 5000;
export const MAX_RESULTS_PER_SOURCE = 500;

export interface SearchError {
  source: string;
  error: string;
}

export interface SearchAnswer {
  results: SearchResult[];
  // Sources that failed, timed out or aren't running; the others still
  // answer.
  errors: SearchError[];
}

const INFO_HASH = /^[0-9a-f]{40}$/i;

// A release title names no file, so only its tags count: the container
// isn't known until the torrent's file list arrives.
export function rokuIssuesFromTitle(title: string): string[] {
  return rokuIssuesFromName(`${title}.mkv`);
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

// A Prowlarr release as a hit. Prowlarr sends some info hashes in upper case
// (Knaben in the 6.0 recording).
export function prowlarrHit(
  prowlarr: Prowlarr,
  release: ProwlarrRelease,
): SourceHit {
  const hash = release.infoHash?.trim() ?? '';
  return {
    title: release.title ?? '',
    size: count(release.size),
    seeders: count(release.seeders),
    leechers: count(release.leechers),
    published: isoDate(release.publishDate),
    indexer:
      typeof release.indexer === 'string' && release.indexer
        ? release.indexer
        : null,
    infoHash: INFO_HASH.test(hash) ? hash.toLowerCase() : null,
    torrent: (signal) => prowlarr.torrentOf(release, signal),
  };
}

export interface ProwlarrSourceOptions {
  // The running Prowlarr, or null while it isn't (step 6.2 starts it).
  prowlarr: () => Prowlarr | null;
  // Why it isn't running, shown when prowlarr() is null.
  reason?: () => string;
}

export function prowlarrSource({
  prowlarr,
  reason = () => 'Search is off. Turn it on in Settings',
}: ProwlarrSourceOptions): SearchSource {
  return {
    name: 'Prowlarr',
    unavailable: () => (prowlarr() ? null : reason()),
    search: async (query, signal) => {
      const running = prowlarr();
      if (!running) throw new Error(reason());
      const releases = await running.search(query, signal);
      return releases.map((release) => prowlarrHit(running, release));
    },
  };
}

interface Kept {
  hit: SourceHit;
  expires: number;
}

// The results of recent searches, by id, so an add needs only the id.
export class SearchResults {
  readonly #kept = new Map<string, Kept>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  get size(): number {
    return this.#kept.size;
  }

  keep(hit: SourceHit): string {
    this.#prune();
    // 96 bits, so ids can't be guessed or collide.
    const id = randomBytes(12).toString('base64url');
    this.#kept.set(id, { hit, expires: this.#now() + RESULT_TTL_MS });
    // Maps keep insertion order, so the first entries are the oldest.
    while (this.#kept.size > MAX_KEPT_RESULTS) {
      const oldest = this.#kept.keys().next().value as string;
      this.#kept.delete(oldest);
    }
    return id;
  }

  get(id: string): SourceHit | undefined {
    const kept = this.#kept.get(id);
    if (!kept) return undefined;
    if (kept.expires <= this.#now()) {
      this.#kept.delete(id);
      return undefined;
    }
    return kept.hit;
  }

  #prune(): void {
    const now = this.#now();
    for (const [id, kept] of this.#kept) {
      if (kept.expires > now) break;
      this.#kept.delete(id);
    }
  }
}

// Best seeded first; a source that gives no count goes after those that do,
// then newest first.
export function compareResults(a: SearchResult, b: SearchResult): number {
  const seeds = (b.seeders ?? -1) - (a.seeders ?? -1);
  if (seeds !== 0) return seeds;
  return (b.published ?? '').localeCompare(a.published ?? '');
}

export interface SearchOptions {
  sources: readonly SearchSource[];
  results: SearchResults;
  // Whether a torrent with this info hash is already in the list.
  added: (infoHash: string) => boolean;
  timeoutMs?: number;
}

function message(err: unknown): string {
  if (err instanceof Error && err.name === 'TimeoutError') {
    return 'took too long to answer';
  }
  return err instanceof Error && err.message ? err.message : 'failed';
}

// Asks every available source at once. Results with the same info hash from
// several indexers are listed once, keeping the best seeded.
export async function search(
  query: SearchQuery,
  { sources, results, added, timeoutMs = SOURCE_TIMEOUT_MS }: SearchOptions,
): Promise<SearchAnswer> {
  const errors: SearchError[] = [];
  const asked = sources.filter((source) => {
    const reason = source.unavailable();
    if (reason) errors.push({ source: source.name, error: reason });
    return !reason;
  });
  const answers = await Promise.all(
    asked.map(async (source) => {
      try {
        const hits = await source.search(query, AbortSignal.timeout(timeoutMs));
        return { source, hits: hits.slice(0, MAX_RESULTS_PER_SOURCE) };
      } catch (err) {
        errors.push({ source: source.name, error: message(err) });
        return { source, hits: [] };
      }
    }),
  );

  const byHash = new Map<string, SearchResult>();
  const found: SearchResult[] = [];
  for (const { source, hits } of answers) {
    for (const hit of hits) {
      if (!hit.title) continue;
      const result: SearchResult = {
        id: '',
        title: hit.title,
        size: hit.size,
        seeders: hit.seeders,
        leechers: hit.leechers,
        webSeeded: hit.webSeeded ?? false,
        published: hit.published,
        source: source.name,
        indexer: hit.indexer,
        infoHash: hit.infoHash,
        added: hit.infoHash ? added(hit.infoHash) : false,
        roku: rokuIssuesFromTitle(hit.title),
        // The Internet Archive's titles are already a film's name.
        work: searchWork(hit.title, hit.webSeeded ?? false),
      };
      const same = hit.infoHash ? byHash.get(hit.infoHash) : undefined;
      if (same && compareResults(same, result) <= 0) continue;
      result.id = results.keep(hit);
      if (same) found.splice(found.indexOf(same), 1, result);
      else found.push(result);
      if (hit.infoHash) byHash.set(hit.infoHash, result);
    }
  }
  return { results: found.sort(compareResults), errors };
}
