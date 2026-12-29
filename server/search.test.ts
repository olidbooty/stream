import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  Prowlarr,
  type ProwlarrRelease,
  type SearchQuery,
} from './prowlarr.js';
import {
  MAX_KEPT_RESULTS,
  prowlarrHit,
  prowlarrSource,
  RESULT_TTL_MS,
  rokuIssuesFromTitle,
  SearchResults,
  type SearchSource,
  type SourceHit,
  search,
} from './search.js';

const LINUX = JSON.parse(
  readFileSync(
    new URL('../test/fixtures/prowlarr/search-linux.json', import.meta.url),
    'utf8',
  ),
) as ProwlarrRelease[];

const QUERY: SearchQuery = {
  query: 'debian',
  kind: 'any',
  season: null,
  episode: null,
};

const hit = (overrides: Partial<SourceHit> = {}): SourceHit => ({
  title: 'Film',
  size: 1000,
  seeders: 1,
  leechers: 0,
  published: null,
  indexer: null,
  infoHash: null,
  torrent: async () => 'magnet:?xt=urn:btih:x',
  ...overrides,
});

const source = (
  name: string,
  find: SearchSource['search'],
  unavailable: string | null = null,
): SearchSource => ({ name, unavailable: () => unavailable, search: find });

const options = (
  sources: SearchSource[],
  added: (infoHash: string) => boolean = () => false,
) => ({
  sources,
  results: new SearchResults(),
  added,
});

describe('prowlarrHit', () => {
  const prowlarr = new Prowlarr({ url: 'http://127.0.0.1:9696', apiKey: 'k' });

  it('reads every recorded row', () => {
    const hits = LINUX.map((release) => prowlarrHit(prowlarr, release));
    expect(hits[0]).toMatchObject({
      title: 'debian-13.8.0-source-DLBD-3.iso',
      size: 5798205849,
      seeders: 8,
      leechers: 0,
      published: '2026-12-24T07:00:00.000Z',
      indexer: 'LinuxTracker',
      infoHash: '0e61f5a819e19693c3a6cf8dc27e377cf227a24d',
    });
    expect(hits.every((h) => h.infoHash?.match(/^[0-9a-f]{40}$/))).toBe(true);
  });

  it("lower-cases Knaben's info hashes", () => {
    const knaben = LINUX.find((r) => r.indexer === 'Knaben') as ProwlarrRelease;
    expect(prowlarrHit(prowlarr, knaben).infoHash).toBe(
      knaben.infoHash?.toLowerCase(),
    );
  });

  it('leaves out what an indexer gets wrong', () => {
    expect(
      prowlarrHit(prowlarr, {
        title: 'x',
        size: -1,
        seeders: Number.NaN,
        publishDate: 'yesterday',
        infoHash: 'abc',
      }),
    ).toMatchObject({
      size: null,
      seeders: null,
      published: null,
      infoHash: null,
      indexer: null,
    });
  });
});

describe('prowlarrSource', () => {
  it('is unavailable until Prowlarr runs, saying why', () => {
    const off = prowlarrSource({ prowlarr: () => null });
    expect(off.unavailable()).toBe('Search is off. Turn it on in Settings');
    const starting = prowlarrSource({
      prowlarr: () => null,
      reason: () => 'Search is starting, about a minute',
    });
    expect(starting.unavailable()).toBe('Search is starting, about a minute');
  });

  it('searches the running Prowlarr', async () => {
    const fetch = vi.fn(async () => Response.json(LINUX));
    const prowlarr = new Prowlarr({
      url: 'http://127.0.0.1:9696',
      apiKey: 'k',
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const found = await prowlarrSource({ prowlarr: () => prowlarr }).search(
      QUERY,
      new AbortController().signal,
    );
    expect(found).toHaveLength(8);
  });
});

describe('search', () => {
  it('lists the best seeded first, with ids it keeps', async () => {
    const opts = options([
      source('A', async () => [
        hit({ title: 'few', seeders: 1 }),
        hit({ title: 'unknown', seeders: null }),
        hit({ title: 'many', seeders: 9 }),
      ]),
    ]);
    const { results, errors } = await search(QUERY, opts);
    expect(errors).toEqual([]);
    expect(results.map((r) => r.title)).toEqual(['many', 'few', 'unknown']);
    for (const result of results) {
      expect(result.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
      expect(opts.results.get(result.id)?.title).toBe(result.title);
    }
  });

  it('lists a torrent found by two indexers once, the better seeded', async () => {
    const hash = 'a'.repeat(40);
    const { results } = await search(
      QUERY,
      options([
        source('A', async () => [
          hit({ infoHash: hash, seeders: 2, indexer: 'One' }),
          hit({ infoHash: hash, seeders: 5, indexer: 'Two' }),
          hit({ infoHash: hash, seeders: 1, indexer: 'Three' }),
        ]),
      ]),
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ indexer: 'Two', seeders: 5 });
  });

  it('marks results already in the list', async () => {
    const hash = 'b'.repeat(40);
    const { results } = await search(
      QUERY,
      options(
        [source('A', async () => [hit({ infoHash: hash }), hit()])],
        (infoHash) => infoHash === hash,
      ),
    );
    expect(results.map((r) => r.added)).toEqual([true, false]);
  });

  it("marks what a Roku probably can't play from the title", async () => {
    const { results } = await search(
      QUERY,
      options([
        source('A', async () => [
          hit({ title: 'Film.2026.1080p.x265.DTS-GRP', seeders: 2 }),
          hit({ title: 'Film.2026.1080p.x264.AAC-GRP' }),
        ]),
      ]),
    );
    expect(results.map((r) => r.roku)).toEqual([
      ['HEVC video', 'DTS audio'],
      [],
    ]);
  });

  it('reads the film or show each name is a version of (6.9)', async () => {
    const answer = await search(
      QUERY,
      options([
        source('Prowlarr', async () => [
          hit({ title: 'Made.Up.Film.2026.1080p.WEB-DL', seeders: 9 }),
          hit({ title: 'debian-12.1.0-amd64-DVD-1.iso', seeders: 1 }),
        ]),
        source('Internet Archive', async () => [
          hit({
            title: 'Night of the Living Dead',
            webSeeded: true,
            seeders: null,
          }),
        ]),
      ]),
    );
    expect(answer.results.map((result) => result.work)).toEqual([
      {
        kind: 'film',
        title: 'Made Up Film',
        year: 2026,
        season: null,
        episode: null,
        key: 'film:made up film:2026',
        titleKey: 'film:made up film',
      },
      null,
      expect.objectContaining({
        kind: 'film',
        title: 'Night of the Living Dead',
        key: 'film:night of the living dead',
      }),
    ]);
  });

  it('still lists the other sources when one fails or is off', async () => {
    const { results, errors } = await search(
      QUERY,
      options([
        source('Broken', async () => {
          throw new Error('Prowlarr refused the API key');
        }),
        source('Off', async () => [hit()], 'Search is off'),
        source('Fine', async () => [hit({ title: 'ok' })]),
      ]),
    );
    expect(results.map((r) => [r.title, r.source])).toEqual([['ok', 'Fine']]);
    expect(errors).toEqual([
      { source: 'Off', error: 'Search is off' },
      { source: 'Broken', error: 'Prowlarr refused the API key' },
    ]);
  });

  it('gives up on a source that takes too long', async () => {
    const slow = source(
      'Slow',
      (_query, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    const { errors } = await search(QUERY, {
      ...options([slow]),
      timeoutMs: 10,
    });
    expect(errors).toEqual([
      { source: 'Slow', error: 'took too long to answer' },
    ]);
  });
});

describe('SearchResults', () => {
  it('forgets a result after 30 minutes', () => {
    let now = 0;
    const results = new SearchResults(() => now);
    const id = results.keep(hit());
    now = RESULT_TTL_MS - 1;
    expect(results.get(id)).toBeDefined();
    now = RESULT_TTL_MS;
    expect(results.get(id)).toBeUndefined();
  });

  it('keeps at most MAX_KEPT_RESULTS, dropping the oldest', () => {
    const results = new SearchResults(() => 0);
    const first = results.keep(hit());
    for (let i = 0; i < MAX_KEPT_RESULTS; i++) results.keep(hit());
    expect(results.size).toBe(MAX_KEPT_RESULTS);
    expect(results.get(first)).toBeUndefined();
  });

  it('answers nothing for an id it never gave', () => {
    expect(new SearchResults().get('nope')).toBeUndefined();
  });
});

describe('rokuIssuesFromTitle', () => {
  it('reads tags only, since a title names no file type', () => {
    expect(rokuIssuesFromTitle('Show S01 1080p WEB-DL DDP5.1 H.264')).toEqual([
      'Dolby Digital audio',
    ]);
    expect(rokuIssuesFromTitle('Some Film (1950)')).toEqual([]);
  });
});
