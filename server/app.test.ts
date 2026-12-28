import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type WebTorrent from 'webtorrent';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { createApp } from './app.js';
import { KeepAwake } from './keep-awake.js';

describe('createApp', () => {
  let staticDir: string;
  let client: FakeWebTorrent;
  let app: Express;

  beforeAll(() => {
    // A fixture directory keeps these tests independent of `npm run build`.
    staticDir = mkdtempSync(join(tmpdir(), 'stream-public-'));
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><title>stream</title>',
    );
    client = new FakeWebTorrent();
    app = createApp({
      staticDir,
      downloadDir: join(staticDir, 'downloads'),
      client: client as unknown as WebTorrent,
    });
  });

  afterAll(() => {
    rmSync(staticDir, { recursive: true, force: true });
  });

  it('serves index.html at /', async () => {
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.type).toBe('text/html');
    expect(res.text).toContain('<title>stream</title>');
  });

  it('returns 404 for unknown paths', async () => {
    const res = await request(app).get('/does-not-exist');

    expect(res.status).toBe(404);
  });

  it('does not advertise Express', async () => {
    const res = await request(app).get('/');

    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('counts stream requests as watching when given a KeepAwake', async () => {
    const block = vi.fn(() => ({ release: () => {} }));
    const keepAwake = new KeepAwake({ block, log: () => {} });
    const watched = createApp({
      staticDir,
      downloadDir: join(staticDir, 'downloads'),
      client: client as unknown as WebTorrent,
      keepAwake,
    });

    await request(watched).get('/');
    expect(block).not.toHaveBeenCalled();
    await request(watched).get(
      `/api/torrents/${'a'.repeat(40)}/files/0/stream`,
    );

    expect(block).toHaveBeenCalledTimes(1);
    keepAwake.stop();
  });

  it('says how Prowlarr is doing, and that it is off without one', async () => {
    const off = await request(app).get('/api/prowlarr');
    expect(off.body).toEqual({
      state: 'off',
      version: null,
      progress: null,
      error: null,
    });
    const status = {
      state: 'installing' as const,
      version: null,
      progress: { received: 10, total: 100 },
      error: null,
    };
    const withProwlarr = createApp({
      staticDir,
      downloadDir: join(staticDir, 'downloads'),
      client: client as unknown as WebTorrent,
      prowlarr: { status: () => status, remove: async () => {} },
    });
    const res = await request(withProwlarr).get('/api/prowlarr');
    expect(res.body).toEqual(status);
  });

  describe('GET /api/client', () => {
    it('reports a client that is not listening yet', async () => {
      const res = await request(app).get('/api/client');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        listening: false,
        peerPort: null,
        torrents: 0,
        downloadSpeed: 0,
        uploadSpeed: 0,
      });
    });

    it('reports the peer port and torrent count once listening', async () => {
      client.simulateListening(51413);
      const torrent = client.add(
        'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
      );
      torrent.simulateMetadata({
        files: [{ name: 'bunny.mp4', length: 1000 }],
      });
      torrent.simulateDownload(100, { downloadSpeed: 2048 });

      const res = await request(app).get('/api/client');

      expect(res.body).toMatchObject({
        listening: true,
        peerPort: 51413,
        torrents: 1,
        downloadSpeed: 2048,
      });
    });
  });
});
