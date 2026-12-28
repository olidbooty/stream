import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Torrent } from 'webtorrent';
import { el, MKV, mkv, stringEl, uintEl } from '../test/mocks/media-bytes.js';
import { type FakeTorrent, FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { CodecProbe, rokuIssues } from './codec-probe.js';
import { Inspector } from './torrent-inspect.js';

const HASH = 'a'.repeat(40);

// An HEVC film with English DTS sound and no running time in its header.
const FILM = mkv(
  el(
    MKV.TRACKS,
    el(
      MKV.TRACK_ENTRY,
      uintEl(MKV.TRACK_TYPE, 1),
      stringEl(MKV.CODEC_ID, 'V_MPEGH/ISO/HEVC'),
      el(
        MKV.VIDEO,
        uintEl(MKV.PIXEL_WIDTH, 1920),
        uintEl(MKV.PIXEL_HEIGHT, 1080),
      ),
    ),
    el(
      MKV.TRACK_ENTRY,
      uintEl(MKV.TRACK_TYPE, 2),
      stringEl(MKV.CODEC_ID, 'A_DTS'),
      el(MKV.AUDIO, uintEl(MKV.CHANNELS, 6)),
    ),
  ),
  // The rest of the file, as if the video followed.
  new Uint8Array(500_000),
);

let client: FakeWebTorrent;
let torrent: FakeTorrent;

function add(
  file: {
    name: string;
    content?: Uint8Array;
    length?: number;
    available?: number;
  },
  ready = true,
) {
  torrent = client.add(`magnet:?xt=urn:btih:${HASH}`);
  torrent.simulateMetadata({ files: [file], ready });
  return torrent as unknown as Torrent;
}

beforeEach(() => {
  client = new FakeWebTorrent();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Inspector', () => {
  it('reads the header in the background and keeps the answer', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM });

    expect(inspector.facts(real, 0)).toEqual({
      index: 0,
      check: 'checking',
      duration: null,
      tracks: [],
    });
    await inspector.idle();

    const facts = inspector.facts(real, 0);
    expect(facts.check).toBe('done');
    expect(facts.tracks).toEqual([
      {
        type: 'video',
        codec: 'hevc',
        profile: null,
        width: 1920,
        height: 1080,
        channels: null,
        language: 'eng',
        title: null,
        default: true,
        forced: false,
      },
      expect.objectContaining({ type: 'audio', codec: 'dts', channels: 6 }),
    ]);
    // Only the first block was read, once, and the stream was closed.
    expect(torrent.files[0].readStreams).toHaveLength(1);
    expect(torrent.files[0].readStreams[0].stream.destroyed).toBe(true);
  });

  it('gives the Roku marks the header before the file is complete', async () => {
    const probe = new CodecProbe({ run: vi.fn() });
    const inspector = new Inspector({ probe });
    // Nothing in the name says HEVC or DTS.
    const real = add({ name: 'Film.mkv', content: FILM });
    expect(rokuIssues(real, 0, probe)).toEqual([]);

    inspector.facts(real, 0);
    await inspector.idle();

    expect(rokuIssues(real, 0, probe)).toEqual(['HEVC video', 'DTS audio']);
  });

  it("says it couldn't check yet when the pieces don't come, then tries again later", async () => {
    vi.useFakeTimers();
    let now = 0;
    const inspector = new Inspector({
      timeoutMs: 1000,
      retryMs: 5000,
      now: () => now,
    });
    const real = add({ name: 'Film.mkv', content: FILM, available: 0 });

    inspector.facts(real, 0);
    await vi.advanceTimersByTimeAsync(1000);
    await inspector.idle();

    expect(inspector.facts(real, 0).check).toBe('unknown');
    expect(torrent.files[0].readStreams[0].stream.destroyed).toBe(true);

    now = 5000;
    torrent.files[0].available = FILM.length;
    expect(inspector.facts(real, 0).check).toBe('checking');
    await inspector.idle();
    expect(inspector.facts(real, 0).check).toBe('done');
  });

  it('tries again at once when the file completes after a failed read', async () => {
    vi.useFakeTimers();
    const inspector = new Inspector({ timeoutMs: 1000 });
    const real = add({ name: 'Film.mkv', content: FILM, available: 0 });
    inspector.facts(real, 0);
    await vi.advanceTimersByTimeAsync(1000);
    await inspector.idle();

    torrent.files[0].available = FILM.length;
    torrent.simulateDone();

    expect(inspector.facts(real, 0).check).toBe('checking');
  });

  it('reads nothing while the torrent is still checking its data', () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM }, false);

    expect(inspector.facts(real, 0).check).toBe('checking');
    expect(torrent.files[0].readStreams).toHaveLength(0);
  });

  it('reads a paused torrent only from pieces already on disk', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM });
    torrent.pause();

    // Nothing on disk: nothing is read, so nothing is fetched.
    inspector.facts(real, 0);
    await inspector.idle();
    expect(inspector.facts(real, 0).check).toBe('unknown');
    expect(torrent.files[0].readStreams).toHaveLength(0);
  });

  it('reads a paused torrent whose header is on disk, as after a restart', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM });
    torrent.pause();
    // The first 64 KiB block's pieces (16 KiB each).
    torrent.simulatePieces([0, 1, 2, 3]);

    inspector.facts(real, 0);
    await inspector.idle();

    expect(inspector.facts(real, 0).check).toBe('done');
    expect(
      torrent.files[0].readStreams.map(({ start, end }) => [start, end]),
    ).toEqual([[0, 65_535]]);
  });

  it('reads a paused torrent whose file is complete', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM });
    torrent.simulateDone();
    torrent.pause();

    inspector.facts(real, 0);
    await inspector.idle();

    expect(inspector.facts(real, 0).check).toBe('done');
  });

  it('reads a paused torrent again once it is resumed', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM });
    torrent.pause();
    inspector.facts(real, 0);
    await inspector.idle();

    torrent.resume();

    expect(inspector.facts(real, 0).check).toBe('checking');
    await inspector.idle();
    expect(inspector.facts(real, 0).check).toBe('done');
  });

  it('leaves other containers to ffprobe once the file is complete', async () => {
    const run = vi.fn(async () => [
      { codec_type: 'video', codec_name: 'mpeg4', width: 640, height: 360 },
    ]);
    const probe = new CodecProbe({ run });
    const inspector = new Inspector({ probe });
    const real = add({ name: 'Film.avi', length: 1000 });
    torrent.path = '/downloads';

    expect(inspector.facts(real, 0).check).toBe('unsupported');
    expect(torrent.files[0].readStreams).toHaveLength(0);

    torrent.simulateDone();
    inspector.facts(real, 0);
    await probe.idle();

    expect(run).toHaveBeenCalledWith('/downloads/Film.avi');
    expect(inspector.facts(real, 0)).toMatchObject({
      check: 'done',
      tracks: [{ type: 'video', codec: 'mpeg4', width: 640 }],
    });
  });

  it('marks a file that turns out not to be an MKV or MP4 as unsupported', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', length: 100_000 });

    inspector.facts(real, 0);
    await inspector.idle();

    expect(inspector.facts(real, 0).check).toBe('unsupported');
  });

  it('forgets a removed torrent', async () => {
    const inspector = new Inspector();
    const real = add({ name: 'Film.mkv', content: FILM });
    inspector.facts(real, 0);
    await inspector.idle();

    inspector.forget(HASH);

    expect(inspector.facts(real, 0).check).toBe('checking');
  });
});
