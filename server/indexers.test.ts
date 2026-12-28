import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLOUDFLARE,
  fakeProwlarr,
  KEY,
  ORIGIN,
} from '../test/mocks/prowlarr-indexers.js';
import {
  behindCloudflare,
  CHECKS_FILE,
  Indexers,
  IndexersUnavailable,
  UnknownIndexer,
} from './indexers.js';
import { IndexerRefused, Prowlarr } from './prowlarr.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stream-indexers-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setUp(options: Parameters<typeof fakeProwlarr>[0] = {}) {
  const fake = fakeProwlarr(options);
  const client = new Prowlarr({
    url: ORIGIN,
    apiKey: KEY,
    fetch: fake.fetch as typeof fetch,
  });
  let running: Prowlarr | null = client;
  const indexers = new Indexers({
    dir,
    prowlarr: () => running,
    reason: () => 'Search is off. Turn it on in Settings',
    now: () => Date.UTC(2026, 11, 28, 22),
  });
  return {
    fake,
    client,
    indexers,
    stop: () => {
      running = null;
    },
  };
}

describe('Prowlarr indexer client', () => {
  it('adds a site from its schema with the first app profile', async () => {
    const { fake, client } = setUp({
      appProfiles: [
        { id: 4, name: 'Other' },
        { id: 2, name: 'Standard' },
      ],
    });
    const [schema] = await client.indexerSchemas();
    const id = await client.addIndexer(schema);
    expect(id).toBe(1);
    const post = fake.requests.find((r) => r.method === 'POST');
    expect(post?.path).toBe('/api/v1/indexer');
    expect(post?.body).toMatchObject({
      definitionName: 'torrentscsv',
      enable: true,
      appProfileId: 2,
      priority: 25,
      fields: [{ name: 'definitionFile', value: 'torrentscsv' }],
    });
    expect(post?.body).not.toHaveProperty('id');
  });

  it('says why Prowlarr refused a site', async () => {
    const { client } = setUp({ failing: { '1337x': CLOUDFLARE } });
    const schema = (await client.indexerSchemas()).find(
      (item) => item.definitionName === '1337x',
    );
    await expect(client.addIndexer(schema ?? {})).rejects.toThrow(
      new IndexerRefused(CLOUDFLARE),
    );
  });

  it('saves a site whose test gives only a warning', async () => {
    const { fake, client } = setUp({ warning: { knaben: 'Slow answer' } });
    const schema = (await client.indexerSchemas()).find(
      (item) => item.definitionName === 'knaben',
    );
    await client.addIndexer(schema ?? {});
    expect(fake.added).toHaveLength(1);
    expect(fake.requests.map((r) => r.path)).toContain(
      '/api/v1/indexer?forceSave=true',
    );
  });

  it('tests every added site, 400 meaning some failed', async () => {
    const { fake, client } = setUp();
    for (const schema of (await client.indexerSchemas()).slice(0, 2)) {
      await client.addIndexer(schema);
    }
    fake.failing.knaben = 'Site down';
    const results = await client.testIndexers();
    expect([...results]).toEqual([
      [1, null],
      [2, 'Site down'],
    ]);
  });

  it('counts deleting a site that is already gone as done', async () => {
    const { client } = setUp();
    await expect(client.deleteIndexer(99)).resolves.toBeUndefined();
  });
});

describe('Indexers', () => {
  it('lists public torrent sites only, ticked first', async () => {
    const { indexers } = setUp();
    await indexers.setOn('knaben', true);
    const info = await indexers.list();
    expect(info.available).toBe(true);
    expect(info.indexers.map((row) => row.name)).toEqual([
      'knaben',
      '1337x',
      'rutracker-ru',
      'torrentscsv',
    ]);
    expect(info.indexers[0]).toMatchObject({
      title: 'Knaben',
      on: true,
      busy: false,
      supported: true,
      check: { ok: true, message: null, at: '2026-12-28T22:00:00.000Z' },
    });
    expect(info.indexers[2].language).toBe('ru-RU');
  });

  it('keeps a site behind Cloudflare unticked and marked not supported, after a restart too', async () => {
    const { indexers } = setUp({ failing: { '1337x': CLOUDFLARE } });
    const row = await indexers.setOn('1337x', true);
    expect(row).toMatchObject({
      on: false,
      supported: false,
      check: { ok: false, message: CLOUDFLARE },
    });
    const saved = JSON.parse(await readFile(join(dir, CHECKS_FILE), 'utf8'));
    expect(saved['1337x'].ok).toBe(false);

    const again = setUp();
    const listed = await again.indexers.list();
    expect(listed.indexers.at(-1)).toMatchObject({
      name: '1337x',
      supported: false,
    });
  });

  it('unticks by deleting the site from Prowlarr', async () => {
    const { indexers, fake } = setUp();
    await indexers.setOn('torrentscsv', true);
    expect(fake.added).toHaveLength(1);
    const row = await indexers.setOn('torrentscsv', false);
    expect(row.on).toBe(false);
    expect(fake.added).toHaveLength(0);
  });

  it('adds a site once when it is ticked twice at the same time', async () => {
    const { indexers, fake } = setUp();
    await Promise.all([
      indexers.setOn('knaben', true),
      indexers.setOn('knaben', true),
    ]);
    expect(fake.added).toHaveLength(1);
  });

  it('refuses names Prowlarr did not offer, and Prowlarr’s own Internet Archive', async () => {
    const { indexers } = setUp();
    for (const name of ['nope', 'internetarchive', 'beyondhd']) {
      await expect(indexers.setOn(name, true)).rejects.toBeInstanceOf(
        UnknownIndexer,
      );
    }
  });

  it('says why while Prowlarr isn’t running', async () => {
    const { indexers, stop } = setUp();
    stop();
    expect(await indexers.list()).toEqual({
      available: false,
      reason: 'Search is off. Turn it on in Settings',
      indexers: [],
    });
    await expect(indexers.setOn('knaben', true)).rejects.toBeInstanceOf(
      IndexersUnavailable,
    );
  });

  it('tests the ticked sites again', async () => {
    const { indexers, fake } = setUp();
    await indexers.setOn('knaben', true);
    fake.failing.knaben = CLOUDFLARE;
    const info = await indexers.checkAll();
    expect(info.indexers[0]).toMatchObject({
      name: 'knaben',
      on: true,
      supported: false,
      check: { ok: false, message: CLOUDFLARE },
    });
  });

  it('forgets earlier checks once Prowlarr is removed', async () => {
    const { indexers } = setUp({ failing: { '1337x': CLOUDFLARE } });
    await indexers.setOn('1337x', true);
    indexers.forget();
    const row = (await indexers.list()).indexers.find(
      (item) => item.name === '1337x',
    );
    expect(row?.check).toBeNull();
  });
});

describe('behindCloudflare', () => {
  it('spots Prowlarr’s Cloudflare and FlareSolverr messages', () => {
    expect(behindCloudflare(CLOUDFLARE)).toBe(true);
    expect(behindCloudflare('This site may need FlareSolverr')).toBe(true);
    expect(behindCloudflare('Http request timed out')).toBe(false);
    expect(behindCloudflare(null)).toBe(false);
  });
});
