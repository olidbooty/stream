import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type WebTorrent from 'webtorrent';
import {
  CLOUDFLARE,
  fakeProwlarr,
  KEY,
  ORIGIN,
} from '../test/mocks/prowlarr-indexers.js';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { createApp } from './app.js';
import { Indexers } from './indexers.js';
import { Prowlarr } from './prowlarr.js';
import type { ProwlarrStatus } from './prowlarr-runner.js';
import { SettingsStore } from './settings.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stream-prowlarr-api-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const RUNNING: ProwlarrStatus = {
  state: 'running',
  version: '3.2.1.5871',
  progress: null,
  error: null,
};

function setUp({
  running = true,
  failing = {},
}: {
  running?: boolean;
  failing?: Record<string, string>;
} = {}) {
  const fake = fakeProwlarr({ failing });
  const client = new Prowlarr({
    url: ORIGIN,
    apiKey: KEY,
    fetch: fake.fetch as typeof fetch,
  });
  let status: ProwlarrStatus = running
    ? RUNNING
    : { ...RUNNING, state: 'off', version: null };
  const settings = new SettingsStore(dir, {
    diskLimitOn: false,
    diskLimit: null,
    dlnaOn: true,
    searchOn: running,
    archiveOn: true,
    postersOn: true,
  });
  const remove = vi.fn(async () => {
    status = { state: 'off', version: null, progress: null, error: null };
  });
  const indexers = new Indexers({
    dir: join(dir, '.prowlarr'),
    prowlarr: () => (status.state === 'running' ? client : null),
    reason: () => 'Search is off. Turn it on in Settings',
  });
  const app = createApp({
    client: new FakeWebTorrent() as unknown as WebTorrent,
    downloadDir: dir,
    staticDir: dir,
    settings,
    prowlarr: { status: () => status, remove },
    indexers,
  });
  return { app, fake, settings, remove };
}

describe('/api/prowlarr/indexers', () => {
  it('lists the public sites and ticks one', async () => {
    const { app, fake } = setUp();
    const list = await request(app).get('/api/prowlarr/indexers');
    expect(list.status).toBe(200);
    expect(list.body.available).toBe(true);
    expect(list.body.indexers).toHaveLength(4);

    const res = await request(app)
      .put('/api/prowlarr/indexers/torrentscsv')
      .send({ on: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'torrentscsv', on: true });
    expect(fake.added.map((item) => item.definitionName)).toEqual([
      'torrentscsv',
    ]);
  });

  it('answers a refused site with its reason, still unticked', async () => {
    const { app } = setUp({ failing: { '1337x': CLOUDFLARE } });
    const res = await request(app)
      .put('/api/prowlarr/indexers/1337x')
      .send({ on: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      on: false,
      supported: false,
      check: { ok: false, message: CLOUDFLARE },
    });
  });

  it('refuses a bad body, an unknown site, and ticking while search is off', async () => {
    const { app } = setUp();
    const bad = await request(app)
      .put('/api/prowlarr/indexers/knaben')
      .send({ on: 'yes' });
    expect(bad.status).toBe(400);
    const unknown = await request(app)
      .put('/api/prowlarr/indexers/nope')
      .send({ on: true });
    expect(unknown.status).toBe(404);

    const off = setUp({ running: false });
    const list = await request(off.app).get('/api/prowlarr/indexers');
    expect(list.body).toEqual({
      available: false,
      reason: 'Search is off. Turn it on in Settings',
      indexers: [],
    });
    const tick = await request(off.app)
      .put('/api/prowlarr/indexers/knaben')
      .send({ on: true });
    expect(tick.status).toBe(503);
    expect(tick.body.error).toBe('Search is off. Turn it on in Settings');
  });

  it('tests the ticked sites again', async () => {
    const { app, fake } = setUp();
    await request(app).put('/api/prowlarr/indexers/knaben').send({ on: true });
    fake.failing.knaben = 'Site down';
    const res = await request(app).post('/api/prowlarr/indexers/check');
    expect(res.status).toBe(200);
    expect(res.body.indexers[0].check).toMatchObject({
      ok: false,
      message: 'Site down',
    });
  });

  it('never sends Prowlarr’s key or address', async () => {
    const { app } = setUp();
    const res = await request(app).get('/api/prowlarr/indexers');
    expect(res.text).not.toContain(KEY);
    expect(res.text).not.toContain('127.0.0.1');
  });
});

describe('DELETE /api/prowlarr', () => {
  it('turns search off and removes Prowlarr, leaving the Internet Archive on', async () => {
    const { app, settings, remove } = setUp();
    const res = await request(app).delete('/api/prowlarr');
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('off');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(settings.get()).toMatchObject({ searchOn: false, archiveOn: true });
  });
});
