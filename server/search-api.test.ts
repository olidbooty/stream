import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import { type Instance as ParsedTorrent, toTorrentFile } from 'parse-torrent';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type WebTorrent from 'webtorrent';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { createApp } from './app.js';
import { InternetArchive, internetArchiveSource } from './internet-archive.js';
import { Prowlarr, type ProwlarrRelease } from './prowlarr.js';
import { prowlarrSource, type SearchSource } from './search.js';
import { parseQuery } from './search-api.js';

// Step 6.1: GET /api/search and POST /api/search/add, answered from the
// search Prowlarr gave in the 6.0 trial (test/fixtures/prowlarr).

const LINUX = JSON.parse(
  readFileSync(
    new URL('../test/fixtures/prowlarr/search-linux.json', import.meta.url),
    'utf8',
  ),
) as ProwlarrRelease[];
const KEY = 'k'.repeat(32);
const KNABEN_HASH = 'eadaf0efea39406914414d359e0ea16416409bd7';
const KNABEN_MAGNET = `magnet:?xt=urn:btih:${KNABEN_HASH}&dn=debian-12.4.0-amd64-DVD-1.iso&tr=udp%3A%2F%2Fopen.stealth.si%3A80%2Fannounce&tr=http%3A%2F%2F127.0.0.1%3A8080%2Fannounce`;

describe('/api/search', () => {
  let dir: string;
  let client: FakeWebTorrent;
  let fetch: ReturnType<typeof vi.fn>;
  let running: Prowlarr | null;
  let app: Express;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stream-search-'));
    client = new FakeWebTorrent();
    // Prowlarr as the trial found it: the search, and its download links
    // answering 301 to a magnet.
    fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/search') return Response.json(LINUX);
      if (url.pathname === '/4/download') {
        return new Response(null, {
          status: 301,
          headers: { Location: KNABEN_MAGNET },
        });
      }
      return new Response('', { status: 404 });
    });
    running = new Prowlarr({
      url: 'http://127.0.0.1:9696',
      apiKey: KEY,
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    app = createApp({
      staticDir: dir,
      downloadDir: join(dir, 'downloads'),
      client: client as unknown as WebTorrent,
      searchSources: [prowlarrSource({ prowlarr: () => running })],
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    FakeWebTorrent.reset();
    vi.restoreAllMocks();
  });

  const searchFor = (q = 'debian') =>
    request(app).get('/api/search').query({ q });

  describe('GET', () => {
    it('lists the results, best seeded first', async () => {
      const res = await searchFor();
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.errors).toEqual([]);
      expect(res.body.results).toHaveLength(8);
      const seeders = res.body.results.map(
        (r: { seeders: number }) => r.seeders,
      );
      expect(seeders).toEqual([...seeders].sort((a, b) => b - a));
      expect(res.body.results[0]).toEqual({
        id: expect.any(String),
        title: 'debian-13.8.0-source-DLBD-3.iso',
        size: 5798205849,
        seeders: 8,
        leechers: 0,
        webSeeded: false,
        published: '2026-12-24T07:00:00.000Z',
        source: 'Prowlarr',
        indexer: 'LinuxTracker',
        infoHash: '0e61f5a819e19693c3a6cf8dc27e377cf227a24d',
        added: false,
        roku: [],
        work: null,
      });
    });

    it("never sends the page Prowlarr's links or key", async () => {
      const res = await searchFor();
      expect(res.text).not.toContain('127.0.0.1');
      expect(res.text).not.toContain('apikey');
      expect(res.text).not.toContain(KEY);
    });

    it('passes kind, season and episode on to Prowlarr', async () => {
      await request(app)
        .get('/api/search')
        .query({ q: 'Show', kind: 'tv', season: '1', episode: '3' });
      const url = new URL(String(fetch.mock.calls[0][0]));
      expect(url.searchParams.get('type')).toBe('tvsearch');
      expect(url.searchParams.get('query')).toBe('Show {season:1} {episode:3}');
    });

    it('marks a result that is already in the list', async () => {
      client.add(`magnet:?xt=urn:btih:${KNABEN_HASH}`);
      const res = await searchFor();
      const knaben = res.body.results.find(
        (r: { infoHash: string }) => r.infoHash === KNABEN_HASH,
      );
      expect(knaben.added).toBe(true);
    });

    it('answers 400 for a missing or bad query', async () => {
      for (const query of [
        {},
        { q: '   ' },
        { q: 'x'.repeat(201) },
        { q: 'x', kind: 'music' },
        { q: 'x', season: '1' },
        { q: 'x', kind: 'tv', season: '-1' },
        { q: 'x', kind: 'tv', episode: '1.5' },
      ]) {
        const res = await request(app).get('/api/search').query(query);
        expect(res.status, JSON.stringify(query)).toBe(400);
        expect(res.body.error).toEqual(expect.any(String));
      }
      expect(fetch).not.toHaveBeenCalled();
    });

    it('answers 503 with the reason while Prowlarr is not running', async () => {
      running = null;
      const res = await searchFor();
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        error: 'Search is off. Turn it on in Settings',
        errors: [
          {
            source: 'Prowlarr',
            error: 'Search is off. Turn it on in Settings',
          },
        ],
      });
    });

    it('is off by default, until stream runs Prowlarr', async () => {
      const off = createApp({
        staticDir: dir,
        downloadDir: join(dir, 'downloads'),
        client: client as unknown as WebTorrent,
      });
      const res = await request(off).get('/api/search').query({ q: 'x' });
      expect(res.status).toBe(503);
    });

    it('answers 200 with the error when a running source fails', async () => {
      fetch.mockResolvedValueOnce(new Response('', { status: 401 }));
      const res = await searchFor();
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        results: [],
        errors: [{ source: 'Prowlarr', error: 'Prowlarr refused the API key' }],
      });
    });
  });

  describe('POST /add', () => {
    const resultFor = async (indexer: string) => {
      const res = await searchFor();
      return res.body.results.find(
        (r: { indexer: string }) => r.indexer === indexer,
      );
    };
    const addId = (id: unknown) =>
      request(app).post('/api/search/add').send({ id });

    it("adds a result through Prowlarr's link, like a pasted magnet", async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await resultFor('Knaben');
      const res = await addId(result.id);
      expect(res.status).toBe(201);
      expect(res.headers.location).toBe(`/api/torrents/${KNABEN_HASH}`);
      expect(res.body).toMatchObject({ infoHash: KNABEN_HASH });
      // Decision #11: the tracker on a local address was dropped.
      const added = client.torrents[0].torrentId as ParsedTorrent;
      expect(added.infoHash).toBe(KNABEN_HASH);
      expect(added.announce).toEqual(['udp://open.stealth.si:80/announce']);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(KNABEN_HASH),
        'http://127.0.0.1:8080/announce',
      );
      const download = fetch.mock.calls.find(
        ([url]) => new URL(String(url)).pathname === '/4/download',
      );
      expect(download).toBeDefined();
    });

    it('adds a TorrentsCSV result from the magnet in its guid', async () => {
      const result = await resultFor('TorrentsCSV');
      const res = await addId(result.id);
      expect(res.status).toBe(201);
      expect(res.body.infoHash).toBe(
        '94ceb03a8b80f897eaf39d182dfccffc658ac650',
      );
    });

    it('answers 409 for a result that is already added', async () => {
      const result = await resultFor('Knaben');
      expect((await addId(result.id)).status).toBe(201);
      const again = await addId(result.id);
      expect(again.status).toBe(409);
      expect(again.body.torrent.infoHash).toBe(KNABEN_HASH);
    });

    it('answers 404 for an id it never gave or has forgotten', async () => {
      const res = await addId('AAAAAAAAAAAAAAAA');
      expect(res.status).toBe(404);
      expect(res.body.error).toBe(
        'This search result has expired. Search again',
      );
    });

    it('answers 400 for something that is not an id', async () => {
      for (const id of [undefined, 5, 'magnet:?xt=urn:btih:abc', '../x']) {
        expect((await addId(id)).status).toBe(400);
      }
      const notJson = await request(app)
        .post('/api/search/add')
        .type('text/plain')
        .send('x');
      expect(notJson.status).toBe(415);
      const broken = await request(app)
        .post('/api/search/add')
        .type('application/json')
        .send('{');
      expect(broken.status).toBe(400);
    });

    it('answers 502 when the source cannot give the torrent', async () => {
      const failing: SearchSource = {
        name: 'Broken',
        unavailable: () => null,
        search: async () => [
          {
            title: 'x',
            size: null,
            seeders: null,
            leechers: null,
            published: null,
            indexer: null,
            infoHash: null,
            torrent: async () => {
              throw new Error('Prowlarr is not answering');
            },
          },
        ],
      };
      const broken = createApp({
        staticDir: dir,
        downloadDir: join(dir, 'downloads'),
        client: client as unknown as WebTorrent,
        searchSources: [failing],
      });
      const found = await request(broken).get('/api/search').query({ q: 'x' });
      const res = await request(broken)
        .post('/api/search/add')
        .send({ id: found.body.results[0].id });
      expect(res.status).toBe(502);
      expect(res.body.error).toBe(
        "Couldn't get this torrent: Prowlarr is not answering",
      );
    });
  });
});

describe('parseQuery', () => {
  it('reads a TV search', () => {
    expect(
      parseQuery({ q: ' Show ', kind: 'tv', season: '0', episode: '12' }),
    ).toEqual({ query: 'Show', kind: 'tv', season: 0, episode: 12 });
  });

  it('defaults to any kind with no season or episode', () => {
    expect(parseQuery({ q: 'Film', season: '' })).toEqual({
      query: 'Film',
      kind: 'any',
      season: null,
      episode: null,
    });
  });

  it('refuses a repeated parameter', () => {
    expect(typeof parseQuery({ q: ['a', 'b'] })).toBe('string');
  });
});

describe('the Internet Archive (6.1a)', () => {
  // An item's .torrent as archive.org serves it: archive.org's own tracker
  // and web seeds on its data nodes.
  const IA_TORRENT = Buffer.from(
    toTorrentFile({
      info: {
        name: 'sintel',
        length: 1000,
        'piece length': 16384,
        pieces: new Uint8Array(20),
      },
      announce: ['http://bt1.archive.org:6969/announce'],
      urlList: ['https://archive.org/download/', 'http://127.0.0.1/x/'],
    } as unknown as ParsedTorrent),
  );
  let dir: string;
  let client: FakeWebTorrent;
  let archiveFetch: ReturnType<typeof vi.fn>;
  let withArchive: Express;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'stream-search-'));
    client = new FakeWebTorrent();
    archiveFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/advancedsearch.php') {
        return Response.json({
          response: {
            numFound: 1,
            docs: [{ identifier: 'sintel', title: 'Sintel', item_size: 1000 }],
          },
        });
      }
      if (url.pathname === '/download/sintel/sintel_archive.torrent') {
        return new Response(IA_TORRENT);
      }
      return new Response('', { status: 404 });
    });
    withArchive = createApp({
      staticDir: dir,
      downloadDir: join(dir, 'downloads'),
      client: client as unknown as WebTorrent,
      searchSources: [prowlarrSource({ prowlarr: () => null })],
      archiveSource: internetArchiveSource({
        archive: new InternetArchive({
          fetch: archiveFetch as unknown as typeof globalThis.fetch,
        }),
      }),
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    FakeWebTorrent.reset();
    vi.restoreAllMocks();
  });

  it('still searches while Prowlarr is off, and says Prowlarr is off', async () => {
    const res = await request(withArchive)
      .get('/api/search')
      .query({ q: 'sintel' });
    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual([
      { source: 'Prowlarr', error: 'Search is off. Turn it on in Settings' },
    ]);
    expect(res.body.results).toMatchObject([
      {
        title: 'Sintel',
        source: 'Internet Archive',
        seeders: null,
        webSeeded: true,
      },
    ]);
  });

  it("adds a result from the item's .torrent, through the same checks", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const found = await request(withArchive)
      .get('/api/search')
      .query({ q: 'sintel' });
    const res = await request(withArchive)
      .post('/api/search/add')
      .send({ id: found.body.results[0].id });
    expect(res.status).toBe(201);
    const added = client.torrents[0].torrentId as ParsedTorrent;
    // Decision #11: the web seed on a local address was dropped.
    expect(added.urlList).toEqual(['https://archive.org/download/']);
    expect(warn).toHaveBeenCalled();
    expect(String(archiveFetch.mock.calls.at(-1)?.[0])).toBe(
      'https://archive.org/download/sintel/sintel_archive.torrent',
    );
  });
});
