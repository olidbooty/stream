import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_ROWS,
  InternetArchive,
  internetArchiveSource,
  isArchiveUrl,
  titleWords,
  USER_AGENT,
} from './internet-archive.js';
import { selectMedia } from './media.js';
import type { SearchQuery } from './prowlarr.js';
import { SearchResults, search } from './search.js';

// Step 6.1a: the Internet Archive searched by stream itself.

const QUERY: SearchQuery = {
  query: 'night of the living dead',
  kind: 'film',
  season: null,
  episode: null,
};
const HASH = '0123456789abcdef0123456789abcdef01234567';
// A .torrent is a bencoded dictionary; this is enough for readTorrentFile.
const TORRENT = new TextEncoder().encode('d4:infod4:name4:filee');

// advancedsearch.php's JSON, shaped as archive.org documents it.
const ANSWER = {
  responseHeader: { status: 0, QTime: 12 },
  response: {
    numFound: 3,
    start: 0,
    docs: [
      {
        identifier: 'night_of_the_living_dead',
        title: 'Night of the Living Dead',
        item_size: 2147483648,
        publicdate: '2004-02-24T21:07:45Z',
        btih: HASH.toUpperCase(),
        downloads: 3500000,
      },
      {
        identifier: 'NightOfTheLivingDead1968',
        title: ['Night Of The Living Dead (1968)'],
        item_size: '734003200',
        publicdate: 'not a date',
        downloads: 12000,
      },
      { identifier: '../../etc/passwd', title: 'Not an item' },
      { title: 'No identifier' },
    ],
  },
};

type FetchArgs = [URL, RequestInit];

function fake(answer: (url: URL) => Response) {
  const fetch = vi.fn(async (input: string | URL | Request) =>
    answer(new URL(String(input))),
  );
  const archive = new InternetArchive({
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { fetch, archive };
}

describe('titleWords', () => {
  it('keeps the words and drops what Lucene would read as syntax', () => {
    expect(titleWords('Night of the Living Dead')).toEqual([
      'night',
      'of',
      'the',
      'living',
      'dead',
    ]);
    expect(titleWords('title:x OR (y) "z" -w *')).toEqual([
      'title',
      'x',
      'or',
      'y',
      'z',
      'w',
    ]);
    expect(titleWords(' :() ')).toEqual([]);
  });
});

describe('InternetArchive', () => {
  it('asks for videos with a torrent, by title, most downloaded first', () => {
    const { archive } = fake(() => Response.json(ANSWER));
    const url = archive.searchUrl({ ...QUERY, query: 'Sintel AND NOT x' });
    expect(url?.origin).toBe('https://archive.org');
    expect(url?.pathname).toBe('/advancedsearch.php');
    expect(url?.searchParams.get('q')).toBe(
      'title:(sintel AND and AND not AND x) AND mediatype:(movies) AND format:("Archive BitTorrent")',
    );
    expect(url?.searchParams.getAll('fl[]')).toEqual([
      'identifier',
      'title',
      'item_size',
      'publicdate',
      'btih',
      'downloads',
    ]);
    expect(url?.searchParams.getAll('sort[]')).toEqual(['downloads desc']);
    expect(url?.searchParams.get('rows')).toBe(String(ARCHIVE_ROWS));
    expect(url?.searchParams.get('output')).toBe('json');
  });

  it('uses only the words for a TV search', () => {
    const { archive } = fake(() => Response.json(ANSWER));
    const url = archive.searchUrl({
      query: 'Flash Gordon',
      kind: 'tv',
      season: 1,
      episode: 2,
    });
    expect(url?.searchParams.get('q')).toMatch(/^title:\(flash AND gordon\) /);
  });

  it('turns the rows into hits shown as web seeded', async () => {
    const { archive, fetch } = fake(() => Response.json(ANSWER));
    const hits = await archive.search(QUERY);
    expect(hits.map(({ torrent: _, ...hit }) => hit)).toEqual([
      {
        title: 'Night of the Living Dead',
        size: 2147483648,
        seeders: null,
        leechers: null,
        webSeeded: true,
        published: '2004-02-24T21:07:45.000Z',
        indexer: null,
        infoHash: HASH,
      },
      {
        title: 'Night Of The Living Dead (1968)',
        size: 734003200,
        seeders: null,
        leechers: null,
        webSeeded: true,
        published: null,
        indexer: null,
        infoHash: null,
      },
    ]);
    const [, init] = fetch.mock.calls[0] as unknown as FetchArgs;
    expect(new Headers(init.headers).get('User-Agent')).toBe(USER_AGENT);
    expect(USER_AGENT).not.toMatch(/prowlarr/i);
  });

  it('does not ask archive.org when no words are left', async () => {
    const { archive, fetch } = fake(() => Response.json(ANSWER));
    expect(await archive.search({ ...QUERY, query: '"()"' })).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says so when archive.org is busy, failing or sends nonsense', async () => {
    const busy = fake(() => new Response('', { status: 429 }));
    await expect(busy.archive.search(QUERY)).rejects.toThrow(
      'archive.org is busy. Try again in a minute',
    );
    const down = fake(() => new Response('', { status: 503 }));
    await expect(down.archive.search(QUERY)).rejects.toThrow(
      'archive.org is having trouble (503)',
    );
    const html = fake(() => new Response('<html>'));
    await expect(html.archive.search(QUERY)).rejects.toThrow('not JSON');
    const odd = fake(() => Response.json({ error: 'x' }));
    await expect(odd.archive.search(QUERY)).rejects.toThrow('no list');
    const offline = new InternetArchive({
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    await expect(offline.search(QUERY)).rejects.toThrow(
      'archive.org is not answering',
    );
  });

  describe('torrentOf', () => {
    it("fetches the item's .torrent, following archive.org's redirect", async () => {
      const { archive, fetch } = fake((url) => {
        if (url.hostname === 'archive.org') {
          return new Response(null, {
            status: 302,
            headers: {
              Location:
                'https://dn710704.ca.archive.org/0/items/sintel/sintel_archive.torrent',
            },
          });
        }
        return new Response(TORRENT);
      });
      const torrent = await archive.torrentOf('sintel');
      expect(Buffer.from(torrent).toString()).toBe(
        Buffer.from(TORRENT).toString(),
      );
      const urls = fetch.mock.calls.map(([url]) => String(url));
      expect(urls).toEqual([
        'https://archive.org/download/sintel/sintel_archive.torrent',
        'https://dn710704.ca.archive.org/0/items/sintel/sintel_archive.torrent',
      ]);
      for (const [, init] of fetch.mock.calls as unknown as FetchArgs[]) {
        expect(init.redirect).toBe('manual');
      }
    });

    it('never follows a redirect off archive.org', async () => {
      for (const location of [
        'https://evil.example/x.torrent',
        'http://ia800300.us.archive.org/x.torrent',
        'https://archive.org.evil.example/x.torrent',
        'https://archive.org:8443/x.torrent',
        `magnet:?xt=urn:btih:${HASH}`,
      ]) {
        const { archive, fetch } = fake(
          () =>
            new Response(null, {
              status: 302,
              headers: { Location: location },
            }),
        );
        await expect(archive.torrentOf('sintel')).rejects.toThrow(
          'somewhere else',
        );
        expect(fetch).toHaveBeenCalledTimes(1);
      }
    });

    it('stops after a few redirects', async () => {
      const { archive, fetch } = fake(
        () =>
          new Response(null, {
            status: 302,
            headers: { Location: 'https://archive.org/loop' },
          }),
      );
      await expect(archive.torrentOf('sintel')).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    it('refuses an answer that is not a torrent, or too big', async () => {
      const html = fake(() => new Response('<html>'));
      await expect(html.archive.torrentOf('sintel')).rejects.toThrow(
        'not a torrent',
      );
      const big = fake(
        () =>
          new Response(TORRENT, {
            headers: { 'Content-Length': String(11 * 1024 * 1024) },
          }),
      );
      await expect(big.archive.torrentOf('sintel')).rejects.toThrow(
        'not a torrent',
      );
      const missing = fake(() => new Response('', { status: 404 }));
      await expect(missing.archive.torrentOf('sintel')).rejects.toThrow(
        'archive.org has no torrent for this item',
      );
    });

    it('refuses a name that is not an item', async () => {
      const { archive, fetch } = fake(() => new Response(TORRENT));
      await expect(archive.torrentOf('../x')).rejects.toThrow();
      expect(fetch).not.toHaveBeenCalled();
    });
  });
});

describe('isArchiveUrl', () => {
  it('takes archive.org and its data nodes over https only', () => {
    const ok = (url: string) => isArchiveUrl(new URL(url));
    expect(ok('https://archive.org/download/x')).toBe(true);
    expect(ok('https://ia601.us.archive.org/1/items/x')).toBe(true);
    expect(ok('http://archive.org/x')).toBe(false);
    expect(ok('https://notarchive.org/x')).toBe(false);
    expect(ok('https://user@archive.org/x')).toBe(false);
  });
});

describe('internetArchiveSource', () => {
  it('is merged into a search beside the other sources', async () => {
    const { archive } = fake(() => Response.json(ANSWER));
    const answer = await search(QUERY, {
      sources: [
        {
          name: 'Prowlarr',
          unavailable: () => null,
          search: async () => [
            {
              title: 'Seeded',
              size: 1,
              seeders: 5,
              leechers: 0,
              published: null,
              indexer: 'Knaben',
              infoHash: null,
              torrent: async () => 'magnet:?xt=urn:btih:x',
            },
          ],
        },
        internetArchiveSource({ archive }),
      ],
      results: new SearchResults(),
      added: (hash) => hash === HASH,
    });
    expect(answer.errors).toEqual([]);
    expect(
      answer.results.map(({ title, source, webSeeded, added }) => ({
        title,
        source,
        webSeeded,
        added,
      })),
    ).toEqual([
      { title: 'Seeded', source: 'Prowlarr', webSeeded: false, added: false },
      {
        title: 'Night of the Living Dead',
        source: 'Internet Archive',
        webSeeded: true,
        added: true,
      },
      {
        title: 'Night Of The Living Dead (1968)',
        source: 'Internet Archive',
        webSeeded: true,
        added: false,
      },
    ]);
  });

  it('says why when it is turned off', () => {
    const source = internetArchiveSource({ on: () => false });
    expect(source.unavailable()).toBe(
      'The Internet Archive is off. Turn it on in Settings',
    );
    expect(internetArchiveSource().unavailable()).toBeNull();
  });
});

// Real answers from archive.org (test/fixtures/internet-archive).
const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../test/fixtures/internet-archive/${name}`, import.meta.url),
      'utf8',
    ),
  );

describe('recorded from archive.org', () => {
  it('reads a real search answer', async () => {
    const { archive } = fake(() =>
      Response.json(fixture('search-night-of-the-living-dead.json')),
    );
    const hits = await archive.search(QUERY);
    expect(hits).toHaveLength(5);
    expect(hits[2]).toMatchObject({
      title: 'Night of the Living Dead',
      size: 5003733941,
      published: '2007-04-23T23:34:45.000Z',
      infoHash: '6bc1af23a17fd62156ab2f0e41d3c86769c2c66c',
      webSeeded: true,
    });
    expect(hits.every((hit) => hit.infoHash)).toBe(true);
  });

  // Decision #19: an item holds its original and archive.org's derived
  // copies side by side, and the torrent lists them all.
  describe('main-file choice on items with derived copies', () => {
    type ItemFile = { name: string; source: string; size: number };
    const items = fixture('item-files.json') as Record<string, ItemFile[]>;
    const select = (id: string) => {
      const files = (items[id] ?? []).map((file, index) => ({
        index,
        name: file.name,
        path: `${id}/${file.name}`,
        length: file.size,
      }));
      const selection = selectMedia(files);
      const name = (index: number | null) =>
        index === null ? null : files[index]?.name;
      return {
        main: name(selection.mainFile),
        mainSized: selection.videos.slice(0, selection.mainVideos).map(name),
      };
    };

    it('plays the derived h.264 .mp4 over an MPEG-2 original', () => {
      // 598 MB against 1,408 MB: over a third, so main-sized, and it plays
      // in a browser. The 512kb .mp4 and the .ogv are smaller, so extras.
      expect(select('NightOfTheLivingDead-MPEG')).toEqual({
        main: 'NightOfTheLivingDead.mp4',
        mainSized: ['NightOfTheLivingDead.mp4', 'NightOfTheLivingDead.mpg'],
      });
    });

    it('lists several originals as main-sized and leaves the .ogv copies out', () => {
      expect(select('Night_Of_The_Living_Dead_raw_HD_WS')).toEqual({
        main: 'NightOfTheLivingDeadRawUnrestored.mp4',
        mainSized: [
          'NightOfTheLivingDeadRawUnrestored.mp4',
          'NightOfTheLivingDeadRemasteredHD.mp4',
          'NightOfTheLivingDeadWSInternationalPrint.mp4',
        ],
      });
    });
  });
});
