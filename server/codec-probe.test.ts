import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Torrent } from 'webtorrent';
import {
  CodecProbe,
  FfprobeMissing,
  rokuIssues,
  runFfprobe,
} from './codec-probe.js';
import type { ProbedStream } from './roku.js';

const HEVC: ProbedStream[] = [
  { codec_type: 'video', codec_name: 'hevc' },
  { codec_type: 'audio', codec_name: 'aac' },
];

describe('CodecProbe', () => {
  it('probes a complete file once in the background and keeps the answer', async () => {
    const run = vi.fn(async () => HEVC);
    const probe = new CodecProbe({ run });

    expect(probe.lookup('a/0', '/dl/a.mkv')).toBeUndefined();
    expect(probe.lookup('a/0', '/dl/a.mkv')).toBeUndefined();
    await probe.idle();

    expect(probe.lookup('a/0', '/dl/a.mkv')).toEqual(HEVC);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('/dl/a.mkv');
  });

  it('never probes a file that is not complete', async () => {
    const run = vi.fn(async () => HEVC);
    const probe = new CodecProbe({ run });

    expect(probe.lookup('a/0', null)).toBeUndefined();
    await probe.idle();

    expect(run).not.toHaveBeenCalled();
  });

  it('runs one probe at a time', async () => {
    let running = 0;
    let most = 0;
    const run = vi.fn(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return HEVC;
    });
    const probe = new CodecProbe({ run });

    probe.lookup('a/0', '/a');
    probe.lookup('a/1', '/b');
    probe.lookup('a/2', '/c');
    await probe.idle();

    expect(run).toHaveBeenCalledTimes(3);
    expect(most).toBe(1);
  });

  it('falls back to the name for a file ffprobe cannot read', async () => {
    const probe = new CodecProbe({
      run: async () => {
        throw new Error('Invalid data found when processing input');
      },
    });

    probe.lookup('a/0', '/a');
    await probe.idle();

    expect(probe.lookup('a/0', '/a')).toBeUndefined();
  });

  it('stops trying, and says so once, when ffprobe is not installed', async () => {
    const run = vi.fn(async (): Promise<ProbedStream[]> => {
      throw new FfprobeMissing('ffprobe is not installed');
    });
    const log = vi.fn();
    const probe = new CodecProbe({ run, log });

    probe.lookup('a/0', '/a');
    probe.lookup('a/1', '/b');
    await probe.idle();
    probe.lookup('a/2', '/c');
    await probe.idle();

    expect(run).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('rokuIssues', () => {
  function torrent(done: boolean, path = 'Film/Film.x264.mkv'): Torrent {
    return {
      infoHash: 'a'.repeat(40),
      path: '/dl',
      files: [{ path, done }],
    } as unknown as Torrent;
  }

  it('guesses from the name until the probe has the real codecs', async () => {
    const probe = new CodecProbe({ run: async () => HEVC });

    expect(rokuIssues(torrent(false), 0, probe)).toEqual([]);
    expect(rokuIssues(torrent(true), 0, probe)).toEqual([]);
    await probe.idle();

    expect(rokuIssues(torrent(true), 0, probe)).toEqual(['HEVC video']);
  });

  it('uses the name alone without a probe', () => {
    expect(
      rokuIssues(torrent(true, 'Film/Film.x265.mkv'), 0, undefined),
    ).toEqual(['HEVC video']);
  });
});

// Only where ffprobe and ffmpeg are installed, as in the cloud sandbox.
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.runIf(hasFfmpeg)('runFfprobe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stream-probe-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the streams of a real file, even one named like an option', async () => {
    const file = join(dir, '-x264.mkv');
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=64x64:duration=0.2',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=0.2',
      '-c:v',
      'mpeg2video',
      '-c:a',
      'mp2',
      '-shortest',
      `file:${file}`,
    ]);

    const streams = await runFfprobe(file);

    expect(streams.map((stream) => stream.codec_name)).toEqual([
      'mpeg2video',
      'mp2',
    ]);
  });
});
