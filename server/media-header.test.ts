import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  box,
  concat,
  el,
  floatEl,
  MKV,
  mkv,
  mp4MoovAtEnd,
  stringEl,
  uintEl,
} from '../test/mocks/media-bytes.js';
import { runFfprobe } from './codec-probe.js';
import { type ByteReader, readMediaHeader } from './media-header.js';
import type { ProbedStream } from './roku.js';

// A reader over bytes in memory that records each read.
function reader(bytes: Uint8Array) {
  const reads: number[] = [];
  const read: ByteReader = async (start, length) => {
    reads.push(start);
    return bytes.subarray(start, start + length);
  };
  return { read, reads };
}

const header = (bytes: Uint8Array) =>
  readMediaHeader(reader(bytes).read, bytes.length);

function track(type: number, codec: string, ...more: Uint8Array[]) {
  return el(
    MKV.TRACK_ENTRY,
    uintEl(MKV.TRACK_NUMBER, 1),
    uintEl(MKV.TRACK_TYPE, type),
    stringEl(MKV.CODEC_ID, codec),
    ...more,
  );
}

// avcC: version 1, then profile_idc, constraint flags and level.
const avcC = (profile: number, constraints = 0) => [
  1,
  profile,
  constraints,
  40,
];

const FILM_TRACKS = el(
  MKV.TRACKS,
  track(
    1,
    'V_MPEG4/ISO/AVC',
    el(MKV.CODEC_PRIVATE, avcC(110)),
    el(MKV.VIDEO, uintEl(MKV.PIXEL_WIDTH, 1920), uintEl(MKV.PIXEL_HEIGHT, 800)),
  ),
  track(
    2,
    'A_DTS',
    stringEl(MKV.LANGUAGE, 'eng'),
    stringEl(MKV.NAME, 'Director commentary'),
    el(MKV.AUDIO, uintEl(MKV.CHANNELS, 6)),
  ),
  track(
    2,
    'A_AAC',
    stringEl(MKV.LANGUAGE, 'rus'),
    uintEl(MKV.FLAG_DEFAULT, 0),
    el(MKV.AUDIO, uintEl(MKV.CHANNELS, 2)),
  ),
  track(17, 'S_TEXT/UTF8', uintEl(MKV.FLAG_FORCED, 1)),
);

const FILM_INFO = el(
  MKV.INFO,
  uintEl(MKV.TIMESTAMP_SCALE, 1_000_000),
  floatEl(MKV.DURATION, 8_040_000),
);

describe('readMediaHeader: Matroska', () => {
  it('reads the tracks, sizes, languages and running time', async () => {
    const result = await header(mkv(FILM_INFO, FILM_TRACKS));

    expect(result).toEqual({
      container: 'matroska',
      duration: 8040,
      streams: [
        {
          codec_type: 'video',
          codec_name: 'h264',
          profile: 'High 10',
          width: 1920,
          height: 800,
          tags: { language: 'eng' },
          disposition: { default: 1, forced: 0 },
        },
        {
          codec_type: 'audio',
          codec_name: 'dts',
          channels: 6,
          tags: { language: 'eng', title: 'Director commentary' },
          disposition: { default: 1, forced: 0 },
        },
        {
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 2,
          tags: { language: 'rus' },
          disposition: { default: 0, forced: 0 },
        },
        {
          codec_type: 'subtitle',
          codec_name: 'subrip',
          tags: { language: 'eng' },
          disposition: { default: 1, forced: 1 },
        },
      ],
    });
  });

  it('follows the SeekHead to Tracks written after the first Cluster', async () => {
    const cluster = el(MKV.CLUSTER, new Array(200_000).fill(0));
    const seekHeadSize = el(
      MKV.SEEK_HEAD,
      el(
        MKV.SEEK,
        el(MKV.SEEK_ID, [0x16, 0x54, 0xae, 0x6b]),
        el(MKV.SEEK_POSITION, [0, 0, 0, 0]),
      ),
    ).length;
    // Tracks sit after the SeekHead, Info and the Cluster.
    const position = seekHeadSize + FILM_INFO.length + cluster.length;
    const seekHead = el(
      MKV.SEEK_HEAD,
      el(
        MKV.SEEK,
        el(MKV.SEEK_ID, [0x16, 0x54, 0xae, 0x6b]),
        el(MKV.SEEK_POSITION, [
          (position >>> 24) & 0xff,
          (position >>> 16) & 0xff,
          (position >>> 8) & 0xff,
          position & 0xff,
        ]),
      ),
    );
    const bytes = mkv(seekHead, FILM_INFO, cluster, FILM_TRACKS);
    const { read, reads } = reader(bytes);

    const result = await readMediaHeader(read, bytes.length);

    expect(result?.streams.map((stream) => stream.codec_name)).toEqual([
      'h264',
      'dts',
      'aac',
      'subrip',
    ]);
    // The start, then the block holding Tracks: never the Cluster between.
    expect(reads).toEqual([0, 196_608]);
  });

  it('names a FourCC video track and a 10-bit HEVC one', async () => {
    const bitmapInfo = [...new Array(16).fill(0), ...'XVID'].map((part) =>
      typeof part === 'string' ? part.charCodeAt(0) : part,
    );
    const result = await header(
      mkv(
        el(
          MKV.TRACKS,
          track(1, 'V_MS/VFW/FOURCC', el(MKV.CODEC_PRIVATE, bitmapInfo)),
          track(1, 'V_MPEGH/ISO/HEVC', el(MKV.CODEC_PRIVATE, [1, 0x22])),
        ),
      ),
    );

    expect(
      result?.streams.map(({ codec_name, profile }) => [codec_name, profile]),
    ).toEqual([
      ['mpeg4', undefined],
      ['hevc', 'Main 10'],
    ]);
  });

  it('throws on a header cut off by the end of the file', async () => {
    const bytes = mkv(FILM_INFO, FILM_TRACKS);

    await expect(
      header(bytes.subarray(0, bytes.length - 10)),
    ).rejects.toThrow();
  });
});

describe('readMediaHeader: MP4', () => {
  it('finds an index at the end with one read near the end', async () => {
    const bytes = mp4MoovAtEnd(1_000_000, 5400, [
      {
        handler: 'vide',
        entry: 'hvc1',
        width: 3840,
        height: 2160,
        config: { type: 'hvcC', bytes: [1, 0x02] },
      },
      {
        handler: 'soun',
        entry: 'mp4a',
        language: 'eng',
        channels: 6,
        objectType: 0x40,
      },
      { handler: 'soun', entry: 'ac-3', language: 'fra', enabled: false },
      { handler: 'sbtl', entry: 'tx3g', language: 'spa' },
    ]);
    const { read, reads } = reader(bytes);

    const result = await readMediaHeader(read, bytes.length);

    expect(result).toEqual({
      container: 'mp4',
      duration: 5400,
      streams: [
        {
          codec_type: 'video',
          codec_name: 'hevc',
          profile: 'Main 10',
          width: 3840,
          height: 2160,
          tags: { language: 'und' },
          disposition: { default: 1, forced: 0 },
        },
        {
          codec_type: 'audio',
          codec_name: 'aac',
          channels: 6,
          tags: { language: 'eng' },
          disposition: { default: 1, forced: 0 },
        },
        {
          codec_type: 'audio',
          codec_name: 'ac3',
          channels: 2,
          tags: { language: 'fra' },
          disposition: { default: 0, forced: 0 },
        },
        {
          codec_type: 'subtitle',
          codec_name: 'mov_text',
          tags: { language: 'spa' },
          disposition: { default: 1, forced: 0 },
        },
      ],
    });
    // The first block, then the one where mdat ends: nothing in between.
    expect(reads).toEqual([0, 983_040]);
  });

  it('reads MP3 in an MP4 from its esds box', async () => {
    const bytes = mp4MoovAtEnd(10, 60, [
      { handler: 'soun', entry: 'mp4a', objectType: 0x6b },
    ]);

    expect((await header(bytes))?.streams[0].codec_name).toBe('mp3');
  });
});

describe('readMediaHeader: other files', () => {
  it('answers null for a file that is neither', async () => {
    const avi = new TextEncoder().encode('RIFF\0\0\0\0AVI LIST........');
    expect(await header(avi)).toBeNull();
    expect(await header(new Uint8Array(4))).toBeNull();
  });

  it('answers null for an MP4 with no index', async () => {
    const bytes = concat(box('ftyp', [0, 0, 0, 0]), box('mdat', [1, 2, 3]));
    expect(await header(bytes)).toBeNull();
  });
});

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// What both readers must agree on. ffprobe leaves out "und" in some
// containers, and names profiles of codecs the marks don't check.
function comparable(streams: readonly ProbedStream[]) {
  return streams
    .filter((stream) =>
      ['video', 'audio', 'subtitle'].includes(stream.codec_type ?? ''),
    )
    .map((stream) => ({
      type: stream.codec_type,
      codec: stream.codec_name,
      profile: ['h264', 'hevc'].includes(stream.codec_name ?? '')
        ? stream.profile
        : undefined,
      width: stream.width,
      height: stream.height,
      channels: stream.channels,
      language:
        stream.tags?.language === 'und' ? undefined : stream.tags?.language,
      default: stream.disposition?.default,
      forced: stream.disposition?.forced,
    }));
}

// Step 4.6 promises the page and the Roku marks never disagree with ffprobe,
// so the reader is checked against it on files ffmpeg makes.
describe.runIf(hasFfmpeg)('readMediaHeader agrees with ffprobe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stream-header-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const srt = join(dir, 'subs.srt');
  execFileSync('sh', [
    '-c',
    `printf '1\\n00:00:00,000 --> 00:00:01,000\\nHello\\n' > '${srt}'`,
  ]);

  const make = (
    name: string,
    video: string[],
    audio: string[],
    extra: string[],
  ) => {
    const file = join(dir, name);
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:duration=1.5',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=1.5',
      '-i',
      srt,
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-map',
      '1:a',
      '-map',
      '2:s',
      ...video,
      '-pix_fmt',
      'yuv420p',
      ...audio,
      '-metadata:s:a:0',
      'language=eng',
      '-metadata:s:a:1',
      'language=rus',
      '-metadata:s:s:0',
      'language=fre',
      '-disposition:a:1',
      '0',
      ...extra,
      file,
    ]);
    return file;
  };

  const cases: [string, string[], string[], string[]][] = [
    [
      'film.mkv',
      ['-c:v', 'libx264', '-profile:v', 'high'],
      ['-c:a', 'ac3', '-ac', '2'],
      ['-c:s', 'srt'],
    ],
    [
      'film-hevc.mkv',
      ['-c:v', 'libx265', '-x265-params', 'log-level=none'],
      ['-c:a', 'aac'],
      ['-c:s', 'ass'],
    ],
    ['film.mp4', ['-c:v', 'libx264'], ['-c:a', 'aac'], ['-c:s', 'mov_text']],
    [
      'film-faststart.mp4',
      ['-c:v', 'libx264'],
      ['-c:a', 'aac'],
      ['-c:s', 'mov_text', '-movflags', '+faststart'],
    ],
    [
      'film.webm',
      ['-c:v', 'libvpx-vp9', '-deadline', 'realtime'],
      ['-c:a', 'libopus'],
      ['-c:s', 'webvtt'],
    ],
  ];

  for (const [name, video, audio, extra] of cases) {
    it(`on ${name}`, async () => {
      const file = make(name, video, audio, extra);
      const bytes = new Uint8Array(readFileSync(file));

      const ours = await header(bytes);
      const theirs = await runFfprobe(file);

      expect(ours).not.toBeNull();
      expect(comparable(ours?.streams ?? [])).toEqual(comparable(theirs));
      expect(ours?.duration).toBeCloseTo(1.5, 0);
    }, 30_000);
  }
});
