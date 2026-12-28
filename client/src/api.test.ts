import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, type Fetch, searchParams } from './api.js';
import { SAMPLE_HASH, sampleDetail, sampleSummary } from './sample-data.js';

function respond(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stub(response: Response) {
  return vi.fn<Fetch>().mockResolvedValue(response);
}

describe('createApi', () => {
  it('lists torrents', async () => {
    const fetch = stub(respond(200, [sampleSummary()]));
    const torrents = await createApi(fetch).listTorrents();
    expect(fetch).toHaveBeenCalledWith('/api/torrents', undefined);
    expect(torrents).toEqual([sampleSummary()]);
  });

  it('gets one torrent', async () => {
    const fetch = stub(respond(200, sampleDetail()));
    const detail = await createApi(fetch).getTorrent(SAMPLE_HASH);
    expect(fetch).toHaveBeenCalledWith(
      `/api/torrents/${SAMPLE_HASH}`,
      undefined,
    );
    expect(detail.mainFile).toBe(1);
  });

  it('gets which parts of a file are on disk (step 3.9)', async () => {
    const answer = { length: 10, done: false, segments: [1, 0] };
    const fetch = stub(respond(200, answer));
    expect(await createApi(fetch).getPieces(SAMPLE_HASH, 2)).toEqual(answer);
    expect(fetch).toHaveBeenCalledWith(
      `/api/torrents/${SAMPLE_HASH}/files/2/pieces`,
      undefined,
    );
  });

  it('gets the TV playlist addresses', async () => {
    const fetch = stub(
      respond(200, {
        playlistUrls: ['http://192.168.1.20:1234/tv.m3u'],
        dlnaName: null,
      }),
    );
    const tv = await createApi(fetch).getTv();
    expect(fetch).toHaveBeenCalledWith('/api/tv', undefined);
    expect(tv.playlistUrls).toEqual(['http://192.168.1.20:1234/tv.m3u']);
  });

  it('gets and saves the settings', async () => {
    const info = { diskLimit: 5e9, diskUsed: 1e9, diskLimitReached: false };
    const fetch = vi
      .fn<Fetch>()
      .mockImplementation(async () => respond(200, info));
    const api = createApi(fetch);
    expect(await api.getSettings()).toEqual(info);
    expect(fetch).toHaveBeenCalledWith('/api/settings', undefined);

    expect(await api.saveSettings({ diskLimit: null })).toEqual(info);
    expect(fetch).toHaveBeenLastCalledWith('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diskLimit: null }),
    });
  });

  it('lists and deletes leftover files', async () => {
    const info = { pending: false, leftovers: [] };
    const fetch = vi
      .fn<Fetch>()
      .mockImplementation(async () => respond(200, info));
    const api = createApi(fetch);
    expect(await api.getLeftovers()).toEqual(info);
    expect(fetch).toHaveBeenCalledWith('/api/leftovers', undefined);
    fetch.mockImplementation(async () => respond(204));
    await api.deleteLeftover('Old Film');
    expect(fetch).toHaveBeenLastCalledWith('/api/leftovers/Old%20Film', {
      method: 'DELETE',
    });
  });

  it('posts a magnet link as JSON', async () => {
    const fetch = stub(respond(201, sampleSummary()));
    await createApi(fetch).addMagnet('magnet:?xt=urn:btih:abc');
    expect(fetch).toHaveBeenCalledWith('/api/torrents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ magnet: 'magnet:?xt=urn:btih:abc' }),
    });
  });

  it('posts a .torrent file as the raw body', async () => {
    const fetch = stub(respond(201, sampleSummary()));
    const file = new File([new Uint8Array([100, 101])], 'sintel.torrent');
    await createApi(fetch).addTorrentFile(file);
    expect(fetch).toHaveBeenCalledWith('/api/torrents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-bittorrent' },
      body: file,
    });
  });

  it('deletes a torrent', async () => {
    const fetch = stub(new Response(null, { status: 204 }));
    await createApi(fetch).removeTorrent(SAMPLE_HASH);
    expect(fetch).toHaveBeenCalledWith(`/api/torrents/${SAMPLE_HASH}`, {
      method: 'DELETE',
    });
  });

  it('selects another video', async () => {
    const fetch = stub(new Response(null, { status: 204 }));
    await createApi(fetch).selectFile(SAMPLE_HASH, 2);
    expect(fetch).toHaveBeenCalledWith(
      `/api/torrents/${SAMPLE_HASH}/files/2/select`,
      { method: 'POST' },
    );
  });

  it.each(['pause', 'resume'] as const)('posts %s', async (action) => {
    const fetch = stub(new Response(null, { status: 204 }));
    const api = createApi(fetch);
    await (action === 'pause'
      ? api.pauseTorrent(SAMPLE_HASH)
      : api.resumeTorrent(SAMPLE_HASH));
    expect(fetch).toHaveBeenCalledWith(
      `/api/torrents/${SAMPLE_HASH}/${action}`,
      { method: 'POST' },
    );
  });

  it("throws the server's error message with the status", async () => {
    const fetch = stub(
      respond(409, { error: 'This torrent has already been added' }),
    );
    const err = await createApi(fetch)
      .addMagnet('magnet:?xt=urn:btih:abc')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 409,
      message: 'This torrent has already been added',
    });
  });

  it('falls back to the status line when the body is not JSON', async () => {
    const fetch = stub(
      new Response('<h1>Bad Gateway</h1>', {
        status: 502,
        statusText: 'Bad Gateway',
      }),
    );
    await expect(createApi(fetch).listTorrents()).rejects.toMatchObject({
      status: 502,
      message: 'The server answered 502 Bad Gateway',
    });
  });

  it('uses another base path if given', async () => {
    const fetch = stub(respond(200, []));
    await createApi(fetch, '/x').listTorrents();
    expect(fetch).toHaveBeenCalledWith('/x', undefined);
  });

  it('searches, sending season and episode only for TV (step 6.3)', async () => {
    const answer = { results: [], errors: [] };
    const fetch = stub(respond(200, answer));
    const api = createApi(fetch);
    expect(
      await api.search({ query: 'a b', kind: 'tv', season: 2, episode: 5 }),
    ).toEqual(answer);
    expect(fetch).toHaveBeenCalledWith(
      '/api/search?q=a+b&kind=tv&season=2&episode=5',
      undefined,
    );
  });

  it('adds a search result by its id', async () => {
    const fetch = stub(respond(201, sampleSummary()));
    expect(await createApi(fetch).addSearchResult('abc')).toEqual(
      sampleSummary(),
    );
    expect(fetch).toHaveBeenCalledWith('/api/search/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'abc' }),
    });
  });

  it("gives a 503's reason when no source can search", async () => {
    const fetch = stub(
      respond(503, { error: 'Search is starting', errors: [] }),
    );
    await expect(
      createApi(fetch).search({
        query: 'x',
        kind: 'any',
        season: null,
        episode: null,
      }),
    ).rejects.toMatchObject({ status: 503, message: 'Search is starting' });
  });
});

describe('searchParams', () => {
  it('leaves season and episode out unless the search is for TV', () => {
    expect(
      searchParams({ query: 'film', kind: 'film', season: 1, episode: 2 }),
    ).toBe('q=film&kind=film');
    expect(
      searchParams({ query: 'show', kind: 'tv', season: 3, episode: null }),
    ).toBe('q=show&kind=tv&season=3');
  });
});
