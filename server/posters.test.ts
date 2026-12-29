import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type WebTorrent from 'webtorrent';
import {
  GOOD_TOKEN,
  GOOD_V3_KEY,
  posterDatabases,
} from '../test/mocks/poster-databases.js';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { createApp } from './app.js';
import {
  FOUND_TTL_MS,
  imageId,
  MISSED_TTL_MS,
  Posters,
  TMDB_CREDIT,
  tmdbBearer,
} from './posters.js';
import { SettingsStore } from './settings.js';

let dir: string;
let on: boolean;
let now: number;
let databases: ReturnType<typeof posterDatabases>;

function posters(envKey?: string): Posters {
  return new Posters({
    dir: join(dir, '.posters'),
    on: () => on,
    envKey,
    fetch: databases.fetch,
    now: () => now,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stream-posters-'));
  on = true;
  now = Date.parse('2026-12-29T12:00:00Z');
  databases = posterDatabases();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const hosts = () => databases.asked.map((url) => url.hostname);

describe('Posters', () => {
  it('finds shows on TVmaze without a key', async () => {
    const answer = await posters().find({
      kind: 'show',
      title: 'Doctor Who',
      year: 2005,
    });
    expect(answer).toEqual({
      poster: {
        title: 'Doctor Who',
        year: 2005,
        image: `/api/posters/images/${imageId('https://static.tvmaze.com/uploads/images/medium_portrait/2/2005.jpg')}`,
        from: 'TVmaze',
      },
      reason: null,
      off: false,
    });
    // Only the clean title goes out.
    expect(databases.asked[0].searchParams.get('q')).toBe('Doctor Who');
  });

  it('takes TVmaze’s best match when no year is given', async () => {
    const answer = await posters().find({
      kind: 'show',
      title: 'Doctor Who',
      year: null,
    });
    expect(answer.poster?.year).toBe(1963);
  });

  it('asks nobody for films without a key', async () => {
    const answer = await posters().find({
      kind: 'film',
      title: 'Dune',
      year: 2021,
    });
    expect(answer).toEqual({
      poster: null,
      reason: 'Film posters need a TMDB key in Settings',
      off: false,
    });
    expect(databases.asked).toEqual([]);
  });

  it('asks nobody while posters are off', async () => {
    on = false;
    const answer = await posters().find({
      kind: 'show',
      title: 'Doctor Who',
      year: null,
    });
    expect(answer).toMatchObject({ poster: null, off: true });
    expect(databases.asked).toEqual([]);
  });

  it('finds films and shows on TMDB with a read access token', async () => {
    const store = posters(GOOD_TOKEN);
    const film = await store.find({ kind: 'film', title: 'Dune', year: 1984 });
    expect(film.poster).toMatchObject({
      title: 'Dune',
      year: 1984,
      from: 'TMDB',
    });
    const show = await store.find({
      kind: 'show',
      title: 'The Office',
      year: null,
    });
    expect(show.poster).toMatchObject({ title: 'The Office', from: 'TMDB' });
    expect(hosts()).toEqual(['api.themoviedb.org', 'api.themoviedb.org']);
    // The token goes in a header, never the address.
    expect(databases.asked[0].search).not.toContain('eyJ');
  });

  it('sends a v3 API key in the query', async () => {
    const film = await posters(GOOD_V3_KEY).find({
      kind: 'film',
      title: 'Blade Runner 2049',
      year: 2017,
    });
    expect(film.poster?.title).toBe('Blade Runner 2049');
    expect(databases.asked[0].searchParams.get('api_key')).toBe(GOOD_V3_KEY);
  });

  it('asks again without the year when the year finds nothing', async () => {
    const film = await posters(GOOD_TOKEN).find({
      kind: 'film',
      title: 'Blade Runner 2049',
      year: 2018,
    });
    expect(film.poster?.year).toBe(2017);
    expect(databases.asked).toHaveLength(2);
    expect(databases.asked[1].searchParams.has('year')).toBe(false);
  });

  it('says why when TMDB refuses the key', async () => {
    const answer = await posters('x'.repeat(32)).find({
      kind: 'film',
      title: 'Dune',
      year: 2021,
    });
    expect(answer.reason).toBe('TMDB refused the key. Check it in Settings');
  });

  it('answers no poster for a film without one', async () => {
    const answer = await posters(GOOD_TOKEN).find({
      kind: 'film',
      title: 'Posterless',
      year: 2020,
    });
    expect(answer.poster).toMatchObject({ title: 'Posterless', image: null });
  });

  it('keeps answers, found for 30 days and missed for a day', async () => {
    const store = posters(GOOD_TOKEN);
    await store.find({ kind: 'film', title: 'Dune', year: 2021 });
    await store.find({ kind: 'film', title: 'Nothing Here', year: 2021 });
    const asked = databases.asked.length;
    await store.find({ kind: 'film', title: 'dune', year: 2021 });
    await store.find({ kind: 'film', title: 'Nothing Here', year: 2021 });
    expect(databases.asked).toHaveLength(asked);

    now += MISSED_TTL_MS;
    await store.find({ kind: 'film', title: 'Dune', year: 2021 });
    expect(databases.asked).toHaveLength(asked);
    await store.find({ kind: 'film', title: 'Nothing Here', year: 2021 });
    expect(databases.asked.length).toBeGreaterThan(asked);

    const later = databases.asked.length;
    now += FOUND_TTL_MS;
    await store.find({ kind: 'film', title: 'Dune', year: 2021 });
    expect(databases.asked.length).toBeGreaterThan(later);
  });

  it('keeps answers across restarts', async () => {
    const first = posters(GOOD_TOKEN);
    await first.find({ kind: 'film', title: 'Dune', year: 2021 });
    await first.flush();
    const asked = databases.asked.length;
    const second = posters(GOOD_TOKEN);
    await second.load();
    const answer = await second.find({
      kind: 'film',
      title: 'Dune',
      year: 2021,
    });
    expect(answer.poster?.title).toBe('Dune');
    expect(databases.asked).toHaveLength(asked);
    // And the image is still served from it.
    expect(answer.poster?.image).toBeTruthy();
    const id = answer.poster?.image?.split('/').at(-1) ?? '';
    expect(await second.image(id)).not.toBeNull();
  });

  it('asks once for the same title asked twice at once', async () => {
    const store = posters();
    await Promise.all([
      store.find({ kind: 'show', title: 'Doctor Who', year: null }),
      store.find({ kind: 'show', title: 'Doctor Who', year: null }),
    ]);
    expect(databases.asked).toHaveLength(1);
  });

  it('does not keep an answer when the database fails', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const store = new Posters({
      dir: join(dir, '.posters'),
      on: () => true,
      fetch: failing as unknown as typeof fetch,
    });
    const query = { kind: 'show' as const, title: 'Doctor Who', year: null };
    expect(await store.find(query)).toMatchObject({
      poster: null,
      reason: 'TVmaze didn’t answer',
    });
    await store.find(query);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('fetches an image once and keeps it on disk', async () => {
    const store = posters();
    const answer = await store.find({
      kind: 'show',
      title: 'Doctor Who',
      year: 2005,
    });
    const id = answer.poster?.image?.split('/').at(-1) ?? '';
    const image = await store.image(id);
    expect(image?.type).toBe('image/jpeg');
    expect(readFileSync(image?.path ?? '')[0]).toBe(0xff);
    const asked = databases.asked.length;
    await store.image(id);
    expect(databases.asked).toHaveLength(asked);
  });

  it('serves no image it wasn’t given', async () => {
    expect(await posters().image('0'.repeat(24))).toBeNull();
    expect(databases.asked).toEqual([]);
  });

  describe('the key', () => {
    it('is checked with TMDB, then saved for this user only', async () => {
      const store = posters();
      await store.setKey(` ${GOOD_TOKEN} `);
      expect(store.status()).toEqual({
        on: true,
        key: 'saved',
        credit: TMDB_CREDIT,
      });
      const path = join(dir, '.posters', 'tmdb-key');
      expect(readFileSync(path, 'utf8').trim()).toBe(GOOD_TOKEN);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(databases.asked[0].pathname).toBe('/3/authentication');

      const again = posters();
      await again.load();
      expect(again.key()).toBe(GOOD_TOKEN);
    });

    it('is refused when TMDB refuses it, and not saved', async () => {
      const store = posters();
      await expect(store.setKey('z'.repeat(32))).rejects.toThrow(
        'TMDB didn’t accept this key',
      );
      expect(store.status().key).toBeNull();
    });

    it('is refused when it doesn’t look like a key', async () => {
      await expect(posters().setKey('not a key')).rejects.toThrow(
        'doesn’t look like a TMDB key',
      );
      expect(databases.asked).toEqual([]);
    });

    it('can come from TMDB_KEY, and a saved key wins', async () => {
      const store = posters(GOOD_V3_KEY);
      expect(store.status().key).toBe('env');
      await store.setKey(GOOD_TOKEN);
      expect(store.key()).toBe(GOOD_TOKEN);
      await store.removeKey();
      expect(store.key()).toBe(GOOD_V3_KEY);
    });

    it('moves films from no poster to TMDB once saved', async () => {
      const store = posters();
      const before = await store.find({
        kind: 'film',
        title: 'Dune',
        year: 2021,
      });
      expect(before.poster).toBeNull();
      await store.setKey(GOOD_TOKEN);
      const after = await store.find({
        kind: 'film',
        title: 'Dune',
        year: 2021,
      });
      expect(after.poster?.from).toBe('TMDB');
    });
  });

  it('tells a read access token from a v3 key', () => {
    expect(tmdbBearer(GOOD_TOKEN)).toBe(true);
    expect(tmdbBearer(GOOD_V3_KEY)).toBe(false);
  });
});

describe('poster routes', () => {
  let app: Express;
  let settings: SettingsStore;
  let store: Posters;

  beforeEach(() => {
    settings = new SettingsStore(dir);
    store = new Posters({
      dir: join(dir, '.posters'),
      on: () => settings.get().postersOn,
      fetch: databases.fetch,
    });
    app = createApp({
      staticDir: dir,
      downloadDir: dir,
      client: new FakeWebTorrent() as unknown as WebTorrent,
      settings,
      posters: store,
    });
  });

  it('answers a poster for a show and serves its image', async () => {
    const res = await request(app)
      .get('/api/search/poster')
      .query({ kind: 'show', title: 'Doctor Who', year: '2005' })
      .expect(200);
    expect(res.body.poster).toMatchObject({ title: 'Doctor Who', year: 2005 });
    const image = await request(app).get(res.body.poster.image).expect(200);
    expect(image.headers['content-type']).toBe('image/jpeg');
    expect(image.headers['cache-control']).toContain('immutable');
  });

  it('refuses a bad query', async () => {
    await request(app)
      .get('/api/search/poster')
      .query({ kind: 'book', title: 'x' })
      .expect(400);
    await request(app)
      .get('/api/search/poster')
      .query({ kind: 'film', title: '' })
      .expect(400);
    await request(app)
      .get('/api/search/poster')
      .query({ kind: 'film', title: 'Dune', year: '84' })
      .expect(400);
    await request(app).get('/api/posters/images/..%2Fkey').expect(404);
    await request(app)
      .get(`/api/posters/images/${'0'.repeat(24)}`)
      .expect(404);
  });

  it('turns posters off with the postersOn setting', async () => {
    await request(app)
      .put('/api/settings')
      .send({ postersOn: false })
      .expect(200);
    const res = await request(app)
      .get('/api/search/poster')
      .query({ kind: 'show', title: 'Doctor Who' })
      .expect(200);
    expect(res.body).toMatchObject({ poster: null, off: true });
    expect((await request(app).get('/api/posters')).body.on).toBe(false);
  });

  it('saves and removes the key but never sends it back', async () => {
    const saved = await request(app)
      .put('/api/posters/key')
      .send({ key: GOOD_TOKEN })
      .expect(200);
    expect(saved.body.key).toBe('saved');
    const status = await request(app).get('/api/posters').expect(200);
    expect(status.text).not.toContain(GOOD_TOKEN);
    const settingsRes = await request(app).get('/api/settings');
    expect(settingsRes.text).not.toContain(GOOD_TOKEN);
    const removed = await request(app).delete('/api/posters/key').expect(200);
    expect(removed.body.key).toBeNull();
  });

  it('says when TMDB refuses the key', async () => {
    const res = await request(app)
      .put('/api/posters/key')
      .send({ key: 'q'.repeat(32) })
      .expect(400);
    expect(res.body.error).toBe('TMDB didn’t accept this key');
    await request(app).put('/api/posters/key').send({ key: 5 }).expect(400);
    await request(app)
      .put('/api/posters/key')
      .set('Content-Type', 'text/plain')
      .send('key')
      .expect(415);
  });

  it('says when TMDB can’t be reached to check the key', async () => {
    const offline = new Posters({
      dir: join(dir, '.posters'),
      on: () => true,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
    });
    const res = await request(
      createApp({
        staticDir: dir,
        downloadDir: dir,
        client: new FakeWebTorrent() as unknown as WebTorrent,
        posters: offline,
      }),
    )
      .put('/api/posters/key')
      .send({ key: GOOD_TOKEN })
      .expect(502);
    expect(res.body.error).toContain('Couldn’t check the key with TMDB');
    expect(offline.status().key).toBeNull();
  });
});
