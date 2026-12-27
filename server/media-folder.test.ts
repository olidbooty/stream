import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type WebTorrent from 'webtorrent';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { createApp } from './app.js';
import { CodecProbe, FfprobeMissing } from './codec-probe.js';
import { CONTENT_DIRECTORY, soapArgs, xmlEscape } from './dlna.js';
import {
  fileId,
  listVideos,
  MediaFolder,
  mediaDirFrom,
  overlaps,
  scanFolder,
} from './media-folder.js';

const noProbe = () =>
  new CodecProbe({
    run: () => Promise.reject(new FfprobeMissing()),
    log: () => {},
  });

let root: string;
let dir: string;

async function put(path: string, bytes: string | number): Promise<void> {
  const file = join(dir, path);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(
    file,
    typeof bytes === 'string' ? bytes : Buffer.alloc(bytes, 7),
  );
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'stream-media-'));
  dir = join(root, 'media');
  await mkdir(dir);
  await put('Film (2020)/Film.mkv', 4000);
  await put(
    'Film (2020)/Film.en.srt',
    '1\n00:00:01,000 --> 00:00:02,000\nHi\n',
  );
  await put('Film (2020)/Sample/sample.mkv', 100);
  await put('Show/Season 1/Show.S01E02.mp4', 1000);
  await put('Show/Season 1/Show.S01E01.mp4', 1000);
  await put('Clip.webm', 300);
  await put('notes.txt', 'not media');
  await put('.hidden/Secret.mp4', 10);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('scanFolder', () => {
  it('finds videos and subtitles, leaving out hidden files and others', async () => {
    const paths = (await scanFolder(dir)).map((file) => file.path).sort();
    expect(paths).toEqual([
      'Clip.webm',
      'Film (2020)/Film.en.srt',
      'Film (2020)/Film.mkv',
      'Film (2020)/Sample/sample.mkv',
      'Show/Season 1/Show.S01E01.mp4',
      'Show/Season 1/Show.S01E02.mp4',
    ]);
  });

  it('never follows a symbolic link out of the folder', async () => {
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'Private.mp4'), 'x');
    await symlink(outside, join(dir, 'Linked'));
    await symlink(join(outside, 'Private.mp4'), join(dir, 'Private.mp4'));
    const paths = (await scanFolder(dir)).map((file) => file.path);
    expect(paths.some((path) => path.includes('Private'))).toBe(false);
  });

  it('stops at the file cap', async () => {
    expect(await scanFolder(dir, 2)).toHaveLength(2);
  });

  it('gives each file an id from its path', async () => {
    const [file] = await scanFolder(dir);
    expect(file.id).toBe(fileId(file.path));
    expect(file.id).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('listVideos', () => {
  it('orders loose files, then each top folder, episodes in order', async () => {
    const videos = listVideos(await scanFolder(dir));
    expect(videos.map((video) => video.title)).toEqual([
      'Clip',
      'Film',
      'sample',
      'Show S01E01',
      'Show S01E02',
    ]);
    const film = videos[1];
    expect(film.media).toBe('video-may-not-play');
    expect(film.subtitles).toEqual([
      { id: fileId('Film (2020)/Film.en.srt'), language: 'en' },
    ]);
    expect(videos[2].sample).toBe(true);
    expect(videos[3].episode?.episode).toBe(1);
    // Step 3.15: what the player offers when each one ends.
    expect(videos.map((video) => video.next)).toEqual([
      null,
      null,
      null,
      videos[4].id,
      null,
    ]);
  });
});

describe('MediaFolder', () => {
  it('rescans only once the last scan is older than the rescan time', async () => {
    let now = 0;
    const folder = new MediaFolder(dir, { now: () => now, rescanMs: 1000 });
    expect((await folder.list()).videos).toHaveLength(5);
    await put('New.mp4', 10);
    now = 999;
    expect((await folder.list()).videos).toHaveLength(5);
    now = 1000;
    expect((await folder.list()).videos).toHaveLength(6);
  });

  it('marks HEVC by name for a Roku', async () => {
    await put('Other/Show.S02E01.x265.mkv', 10);
    const { videos } = await new MediaFolder(dir).list();
    expect(videos.find((video) => video.name.includes('x265'))?.roku).toEqual([
      'HEVC video',
    ]);
  });
});

describe('overlaps and mediaDirFrom', () => {
  it('spots a folder inside, around or equal to the other', () => {
    expect(overlaps('/data/media', '/data/media')).toBe(true);
    expect(overlaps('/data/downloads/media', '/data/downloads')).toBe(true);
    expect(overlaps('/data', '/data/downloads')).toBe(true);
    expect(overlaps('/data/media', '/data/downloads')).toBe(false);
    expect(overlaps('/data/media-2', '/data/media')).toBe(false);
    expect(overlaps('/data/..media', '/data')).toBe(true);
  });

  it('turns the folder off when unset, missing or overlapping', async () => {
    const logs: string[] = [];
    const log = (message: string) => logs.push(message);
    const downloads = join(root, 'downloads');
    expect(await mediaDirFrom(undefined, downloads, log)).toBeUndefined();
    expect(
      await mediaDirFrom(join(root, 'nope'), downloads, log),
    ).toBeUndefined();
    expect(await mediaDirFrom(dir, dir, log)).toBeUndefined();
    expect(await mediaDirFrom(root, downloads, log)).toBeUndefined();
    expect(logs).toHaveLength(3);
    expect(await mediaDirFrom(dir, downloads, log)).toBe(dir);
  });
});

describe('media folder routes', () => {
  let app: ReturnType<typeof createApp>;
  const film = () => fileId('Film (2020)/Film.mkv');

  beforeEach(() => {
    app = createApp({
      client: new FakeWebTorrent() as unknown as WebTorrent,
      downloadDir: join(root, 'downloads'),
      lanAddresses: () => ['192.168.1.20'],
      dlna: { uuid: 'test-uuid', name: 'stream on studio' },
      probe: noProbe(),
      mediaDir: dir,
    });
  });

  it('lists the videos', async () => {
    const res = await request(app).get('/api/media');
    expect(res.status).toBe(200);
    expect(res.body.on).toBe(true);
    expect(res.body.videos).toHaveLength(5);
    expect(res.body.videos[1]).toMatchObject({
      id: film(),
      path: 'Film (2020)/Film.mkv',
      length: 4000,
    });
  });

  it('answers on: false without a folder', async () => {
    const off = createApp({
      client: new FakeWebTorrent() as unknown as WebTorrent,
      downloadDir: join(root, 'downloads'),
      probe: noProbe(),
    });
    expect((await request(off).get('/api/media')).body).toEqual({
      on: false,
      videos: [],
    });
    expect(
      (await request(off).get(`/api/media/files/${film()}/stream`)).status,
    ).toBe(404);
  });

  it('streams a byte range', async () => {
    const res = await request(app)
      .get(`/api/media/files/${film()}/stream`)
      .set('Range', 'bytes=10-19')
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (chunk: Buffer) => chunks.push(chunk));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(206);
    expect(res.headers['content-range']).toBe('bytes 10-19/4000');
    expect(res.headers['content-type']).toBe('video/x-matroska');
    expect((res.body as Buffer).length).toBe(10);
  });

  it('serves the whole file and HEAD', async () => {
    const res = await request(app).head(`/api/media/files/${film()}/stream`);
    expect(res.status).toBe(200);
    expect(res.headers['content-length']).toBe('4000');
  });

  it('answers 404 for an unknown, malformed or removed file', async () => {
    for (const id of ['ffffffffffffffff', '..%2F..%2Fetc', 'abc']) {
      expect(
        (await request(app).get(`/api/media/files/${id}/stream`)).status,
      ).toBe(404);
    }
    await rm(join(dir, 'Film (2020)/Film.mkv'));
    expect(
      (await request(app).get(`/api/media/files/${film()}/stream`)).status,
    ).toBe(404);
  });

  it('converts .srt subtitles to WebVTT', async () => {
    const id = fileId('Film (2020)/Film.en.srt');
    const res = await request(app).get(`/api/media/files/${id}/subtitles.vtt`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('WEBVTT');
    expect(res.text).toContain('00:00:01.000 --> 00:00:02.000');
    expect(
      (await request(app).get(`/api/media/files/${film()}/subtitles.vtt`))
        .status,
    ).toBe(400);
  });

  it('adds the videos to the TV playlist, samples left out', async () => {
    const res = await request(app)
      .get('/tv.m3u')
      .set('Host', '192.168.1.20:1234')
      .buffer(true)
      .parse((r, done) => {
        let text = '';
        r.setEncoding('utf8');
        r.on('data', (chunk: string) => {
          text += chunk;
        });
        r.on('end', () => done(null, text));
      });
    const body = res.body as string;
    expect(body).toContain(
      `#EXTINF:-1,Film\nhttp://192.168.1.20:1234/api/media/files/${film()}/stream\n`,
    );
    expect(body).toContain('#EXTINF:-1,Show S01E02');
    expect(body).not.toContain('sample');
  });

  it('lists a Media folder over DLNA', async () => {
    const browse = (objectId: string, flag = 'BrowseDirectChildren') =>
      request(app)
        .post('/dlna/control/ContentDirectory')
        .set('Host', '192.168.1.20:1234')
        .set('SOAPACTION', `"${CONTENT_DIRECTORY}#Browse"`)
        .set('Content-Type', 'text/xml; charset="utf-8"')
        .send(
          '<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
            `<u:Browse xmlns:u="${CONTENT_DIRECTORY}"><ObjectID>${xmlEscape(objectId)}</ObjectID>` +
            `<BrowseFlag>${flag}</BrowseFlag><Filter>*</Filter><StartingIndex>0</StartingIndex>` +
            '<RequestedCount>0</RequestedCount><SortCriteria></SortCriteria></u:Browse></s:Body></s:Envelope>',
        )
        .buffer(true);
    const didl = (res: request.Response) =>
      soapArgs(res.text).get('Result') ?? '';

    const top = await browse('0');
    expect(didl(top)).toContain('id="media"');
    expect(didl(top)).toContain('<dc:title>Media folder</dc:title>');
    expect(didl(top)).toContain('childCount="4"');

    const inside = await browse('media');
    expect(didl(inside)).toContain(`id="media/${film()}"`);
    expect(didl(inside)).toContain(
      `http://192.168.1.20:1234/api/media/files/${fileId('Film (2020)/Film.en.srt')}/subtitles.vtt`,
    );
    expect(didl(inside)).toContain('video/x-matroska');

    const one = await browse(`media/${film()}`, 'BrowseMetadata');
    expect(didl(one)).toContain('<dc:title>Film</dc:title>');

    expect((await browse('media/ffffffffffffffff')).status).toBe(500);
  });

  it('never changes the folder', async () => {
    const before = await readFile(join(dir, 'Film (2020)/Film.mkv'));
    await request(app).get(`/api/media/files/${film()}/stream`);
    await request(app).delete(`/api/media/files/${film()}`);
    await request(app).post(`/api/media/files/${film()}/stream`);
    expect(await readFile(join(dir, 'Film (2020)/Film.mkv'))).toEqual(before);
    expect((await scanFolder(dir)).length).toBe(6);
  });
});
