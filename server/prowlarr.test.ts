import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  magnetFromHash,
  Prowlarr,
  ProwlarrError,
  type ProwlarrRelease,
  type SearchQuery,
} from './prowlarr.js';
import { MAX_TORRENT_FILE_BYTES } from './torrents-api.js';

// Real answers from Prowlarr 3.2.1, recorded on the owner's Mac in step 6.0
// (test/fixtures/prowlarr/README.md).
const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../test/fixtures/prowlarr/${name}`, import.meta.url),
      'utf8',
    ),
  );
const LINUX = fixture('search-linux.json') as ProwlarrRelease[];

const URL_ = 'http://127.0.0.1:9696';
const KEY = 'k'.repeat(32);
const query = (overrides: Partial<SearchQuery> = {}): SearchQuery => ({
  query: 'debian',
  kind: 'any',
  season: null,
  episode: null,
  ...overrides,
});

function prowlarrWith(answer: (url: URL, init?: RequestInit) => Response) {
  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) =>
      answer(new URL(String(input)), init),
  );
  return {
    fetch,
    prowlarr: new Prowlarr({
      url: URL_,
      apiKey: KEY,
      fetch: fetch as unknown as typeof globalThis.fetch,
    }),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('Prowlarr.searchUrl', () => {
  const { prowlarr } = prowlarrWith(() => json([]));

  it('asks every indexer with a plain search', () => {
    const url = prowlarr.searchUrl(query());
    expect(url.origin).toBe(URL_);
    expect(url.pathname).toBe('/api/v1/search');
    expect(url.searchParams.get('query')).toBe('debian');
    expect(url.searchParams.get('type')).toBe('search');
    expect(url.searchParams.getAll('categories')).toEqual([]);
  });

  it('never puts the API key in the URL', () => {
    expect(prowlarr.searchUrl(query()).href).not.toContain(KEY);
  });

  it('searches films in the Movies category', () => {
    const url = prowlarr.searchUrl(query({ kind: 'film' }));
    expect(url.searchParams.get('type')).toBe('movie');
    expect(url.searchParams.getAll('categories')).toEqual(['2000']);
  });

  it('sends season and episode as Prowlarr tokens on a TV search', () => {
    const url = prowlarr.searchUrl(
      query({ query: 'Some Show', kind: 'tv', season: 2, episode: 5 }),
    );
    expect(url.searchParams.get('type')).toBe('tvsearch');
    expect(url.searchParams.getAll('categories')).toEqual(['5000']);
    expect(url.searchParams.get('query')).toBe(
      'Some Show {season:2} {episode:5}',
    );
  });

  it("drops braces from the user's words so they can't add tokens", () => {
    const url = prowlarr.searchUrl(
      query({ query: 'film {imdbid:tt1}', kind: 'tv' }),
    );
    expect(url.searchParams.get('query')).toBe('film imdbid:tt1');
  });
});

describe('Prowlarr.search', () => {
  it('reads the recorded search and sends the key in a header', async () => {
    const { prowlarr, fetch } = prowlarrWith(() => json(LINUX));
    const releases = await prowlarr.search(query());
    expect(releases).toHaveLength(8);
    expect(releases.map((r) => r.indexer)).toContain('TorrentsCSV');
    const init = fetch.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)['X-Api-Key']).toBe(KEY);
    expect(init.redirect).toBe('manual');
  });

  it('reads a search with no results', async () => {
    const { prowlarr } = prowlarrWith(() =>
      json(fixture('search-no-results.json')),
    );
    expect(await prowlarr.search(query())).toEqual([]);
  });

  it('leaves out Usenet releases and rows without a title', async () => {
    const { prowlarr } = prowlarrWith(() =>
      json([
        { title: 'nzb', protocol: 'usenet' },
        { protocol: 'torrent' },
        LINUX[0],
      ]),
    );
    expect(await prowlarr.search(query())).toEqual([LINUX[0]]);
  });

  it('says when Prowlarr refuses the key', async () => {
    const { prowlarr } = prowlarrWith(() => new Response('', { status: 401 }));
    await expect(prowlarr.search(query())).rejects.toThrow(
      'Prowlarr refused the API key',
    );
  });

  it("passes on Prowlarr's message for another error", async () => {
    const { prowlarr } = prowlarrWith(() =>
      json({ message: 'Indexer search failed' }, 500),
    );
    await expect(prowlarr.search(query())).rejects.toThrow(
      'Prowlarr answered 500: Indexer search failed',
    );
  });

  it('says when Prowlarr is not running', async () => {
    const { prowlarr } = prowlarrWith(() => {
      throw new TypeError('fetch failed');
    });
    await expect(prowlarr.search(query())).rejects.toBeInstanceOf(
      ProwlarrError,
    );
  });

  it('refuses an answer that is not a list', async () => {
    const { prowlarr } = prowlarrWith(() => json({ records: [] }));
    await expect(prowlarr.search(query())).rejects.toThrow('not a list');
  });
});

describe('Prowlarr.torrentOf', () => {
  const MAGNET = 'magnet:?xt=urn:btih:0e61f5a819e19693c3a6cf8dc27e377cf227a24d';
  const knaben = LINUX.find((r) => r.indexer === 'Knaben') as ProwlarrRelease;
  const csv = LINUX.find((r) => r.indexer === 'TorrentsCSV') as ProwlarrRelease;

  it('takes the magnet in a TorrentsCSV guid without asking Prowlarr', async () => {
    const { prowlarr, fetch } = prowlarrWith(() => json([]));
    expect(await prowlarr.torrentOf(csv)).toBe(csv.guid);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("follows Prowlarr's own link to the magnet it redirects to", async () => {
    const { prowlarr, fetch } = prowlarrWith(
      () => new Response(null, { status: 301, headers: { Location: MAGNET } }),
    );
    expect(await prowlarr.torrentOf(knaben)).toBe(MAGNET);
    expect(String(fetch.mock.calls[0][0])).toBe(knaben.magnetUrl);
  });

  it('reads a .torrent that Prowlarr answers with', async () => {
    const bytes = Buffer.from('d4:infod4:name1:aee');
    const { prowlarr } = prowlarrWith(
      () =>
        new Response(bytes, {
          headers: { 'Content-Type': 'application/x-bittorrent' },
        }),
    );
    const found = await prowlarr.torrentOf({
      ...knaben,
      magnetUrl: undefined,
      downloadUrl: `${URL_}/4/download?apikey=x&link=y`,
    });
    expect(Buffer.from(found as Uint8Array).equals(bytes)).toBe(true);
  });

  it('never follows a redirect to a web address', async () => {
    const { prowlarr, fetch } = prowlarrWith(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'http://192.168.1.1/admin' },
        }),
    );
    const found = await prowlarr.torrentOf(knaben);
    expect(fetch).toHaveBeenCalledTimes(1);
    // Falls back to the info hash, lower-cased.
    expect(found).toBe(magnetFromHash(knaben));
    expect(found).toContain(`xt=urn:btih:${knaben.infoHash?.toLowerCase()}`);
  });

  it('never fetches a link that is not on Prowlarr', async () => {
    const { prowlarr, fetch } = prowlarrWith(() => json([]));
    const found = await prowlarr.torrentOf({
      ...knaben,
      magnetUrl: 'http://192.168.1.1/steal',
      downloadUrl: 'https://tracker.example/file.torrent',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(found).toBe(magnetFromHash(knaben));
  });

  it('refuses a body that is too big or not a .torrent', async () => {
    const big = new Uint8Array(MAX_TORRENT_FILE_BYTES + 1).fill(0x64);
    for (const body of [big, Buffer.from('<html>login</html>')]) {
      const { prowlarr } = prowlarrWith(() => new Response(body));
      expect(await prowlarr.torrentOf(knaben)).toBe(magnetFromHash(knaben));
    }
  });

  it('fails when there is nothing to add', async () => {
    const { prowlarr } = prowlarrWith(() => new Response('', { status: 404 }));
    await expect(
      prowlarr.torrentOf({ title: 'x', magnetUrl: knaben.magnetUrl }),
    ).rejects.toThrow('no magnet link or .torrent');
  });
});

describe('magnetFromHash', () => {
  it('builds a magnet with the name', () => {
    expect(
      magnetFromHash({
        title: 'debian 12.iso',
        infoHash: 'EADAF0EFEA39406914414D359E0EA16416409BD7',
      }),
    ).toBe(
      'magnet:?xt=urn:btih:eadaf0efea39406914414d359e0ea16416409bd7&dn=debian+12.iso',
    );
  });

  it('refuses something that is not an info hash', () => {
    expect(magnetFromHash({ title: 'x', infoHash: 'nope' })).toBeNull();
    expect(magnetFromHash({ title: 'x' })).toBeNull();
  });
});

describe('Prowlarr calls that would hang (step 6.6)', () => {
  // As a frozen Prowlarr: accepts the call and never answers.
  const frozen = (async (_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason),
      );
    })) as typeof fetch;

  it('gives up on a call with no signal of its own', async () => {
    const prowlarr = new Prowlarr({
      url: URL_,
      apiKey: KEY,
      fetch: frozen,
      timeoutMs: 50,
    });
    await expect(prowlarr.indexers()).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    await expect(prowlarr.indexerSchemas()).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });

  it('leaves a call with its own signal to that signal', async () => {
    const prowlarr = new Prowlarr({
      url: URL_,
      apiKey: KEY,
      fetch: frozen,
      timeoutMs: 50,
    });
    const own = new AbortController();
    const search = prowlarr.search(query(), own.signal);
    let settled = false;
    search
      .catch(() => {})
      .finally(() => {
        settled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(settled).toBe(false);
    own.abort();
    await expect(search).rejects.toBeDefined();
  });
});
