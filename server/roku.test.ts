import { describe, expect, it } from 'vitest';
import {
  isRoku,
  rokuIssuesFromName,
  rokuIssuesFromStreams,
  withRokuIssues,
} from './roku.js';

describe('rokuIssuesFromName', () => {
  it('marks HEVC and AV1 under their usual release tags', () => {
    for (const name of [
      'Film.2026.1080p.BluRay.HEVC.x265-GRP.mkv',
      'Film 2026 1080p x265.mkv',
      'Film.2026.H.265.mkv',
      'Film.2026.h265.mp4',
    ]) {
      expect(rokuIssuesFromName(name)).toEqual(['HEVC video']);
    }
    expect(rokuIssuesFromName('Film.2026.2160p.AV1.Opus.mkv')).toEqual([
      'AV1 video',
    ]);
  });

  it('leaves H.264 with AAC alone', () => {
    expect(rokuIssuesFromName('Film.2026.1080p.WEB.x264.AAC.mp4')).toEqual([]);
    expect(rokuIssuesFromName('Show S01/Show.S01E01.H.264.mkv')).toEqual([]);
  });

  it('reads the codec from a season folder', () => {
    expect(rokuIssuesFromName('Show.S01.1080p.x265/Show.S01E01.mkv')).toEqual([
      'HEVC video',
    ]);
  });

  it('marks audio the Roku does not list', () => {
    expect(rokuIssuesFromName('Film.2026.1080p.x264.DTS-HD.MA.mkv')).toEqual([
      'DTS audio',
    ]);
    expect(rokuIssuesFromName('Film.2026.TrueHD.Atmos.x264.mkv')).toEqual([
      'TrueHD audio',
    ]);
    for (const name of [
      'Film.2026.WEB.DDP5.1.x264.mkv',
      'Film.2026.WEB.DD5.1.x264.mkv',
      'Film.2026.WEB.DD+.x264.mkv',
      'Film.2026.AC3.x264.mkv',
      'Film.2026.E-AC-3.x264.mkv',
    ]) {
      expect(rokuIssuesFromName(name)).toEqual(['Dolby Digital audio']);
    }
  });

  it('marks 10-bit H.264, but not 10-bit HEVC twice', () => {
    expect(rokuIssuesFromName('Show.S01E01.Hi10P.mkv')).toEqual([
      '10-bit H.264 video',
    ]);
    expect(rokuIssuesFromName('Show.S01E01.x265.10bit.mkv')).toEqual([
      'HEVC video',
    ]);
  });

  it('marks containers other than MKV, MOV and MP4', () => {
    expect(rokuIssuesFromName('Film.2026.XviD.avi')).toEqual([
      '.avi file',
      'XviD video',
    ]);
    expect(rokuIssuesFromName('Film.webm')).toEqual(['.webm file']);
    expect(rokuIssuesFromName('Film.m4v')).toEqual([]);
    expect(rokuIssuesFromName('Film.MOV')).toEqual([]);
  });

  it('does not read tags inside words or numbers', () => {
    expect(rokuIssuesFromName('Dtsville.2026.mkv')).toEqual([]);
    expect(rokuIssuesFromName('Hevcorp.Story.mkv')).toEqual([]);
    expect(rokuIssuesFromName('Room.1265.mkv')).toEqual([]);
    expect(rokuIssuesFromName('Odd.Squad.mp4')).toEqual([]);
  });
});

describe('rokuIssuesFromStreams', () => {
  const h264 = { codec_type: 'video', codec_name: 'h264', profile: 'High' };
  const aac = { codec_type: 'audio', codec_name: 'aac' };

  it('passes H.264 or MPEG-2 video with listed audio', () => {
    expect(rokuIssuesFromStreams('a.mp4', [h264, aac])).toEqual([]);
    expect(
      rokuIssuesFromStreams('a.mkv', [
        { codec_type: 'video', codec_name: 'mpeg2video' },
        { codec_type: 'audio', codec_name: 'pcm_s16le' },
      ]),
    ).toEqual([]);
  });

  it('names the video codec it cannot play, whatever the file name says', () => {
    expect(
      rokuIssuesFromStreams('Film.x264.mkv', [
        { codec_type: 'video', codec_name: 'hevc', profile: 'Main 10' },
        aac,
      ]),
    ).toEqual(['HEVC video']);
    expect(
      rokuIssuesFromStreams('a.mkv', [
        { codec_type: 'video', codec_name: 'h264', profile: 'High 10' },
        aac,
      ]),
    ).toEqual(['10-bit H.264 video']);
    expect(
      rokuIssuesFromStreams('a.mkv', [
        {
          codec_type: 'video',
          codec_name: 'h264',
          profile: 'High 4:4:4 Predictive',
        },
        aac,
      ]),
    ).toEqual(['H.264 High 4:4:4 Predictive video']);
  });

  it('allows VP9 only in MKV', () => {
    const vp9 = { codec_type: 'video', codec_name: 'vp9' };
    expect(rokuIssuesFromStreams('a.mkv', [vp9, aac])).toEqual([]);
    expect(rokuIssuesFromStreams('a.mp4', [vp9, aac])).toEqual(['VP9 video']);
  });

  it('skips cover art when finding the video', () => {
    expect(
      rokuIssuesFromStreams('a.mkv', [
        {
          codec_type: 'video',
          codec_name: 'mjpeg',
          disposition: { attached_pic: 1 },
        },
        h264,
        aac,
      ]),
    ).toEqual([]);
  });

  it('judges the audio track the Roku starts with', () => {
    const dts = { codec_type: 'audio', codec_name: 'dts' };
    expect(rokuIssuesFromStreams('a.mkv', [h264, dts, aac])).toEqual([
      'DTS audio',
    ]);
    expect(
      rokuIssuesFromStreams('a.mkv', [
        h264,
        dts,
        { ...aac, disposition: { default: 1 } },
      ]),
    ).toEqual([]);
    expect(
      rokuIssuesFromStreams('a.mkv', [
        h264,
        { codec_type: 'audio', codec_name: 'eac3' },
      ]),
    ).toEqual(['Dolby Digital audio']);
  });

  it('keeps the container check', () => {
    expect(rokuIssuesFromStreams('a.ts', [h264, aac])).toEqual(['.ts file']);
  });
});

describe('isRoku', () => {
  it('knows a Roku by its User-Agent', () => {
    expect(isRoku('Roku/DVP-14.0 (14.0.4183-88)')).toBe(true);
    expect(isRoku('Roku/4800X-7 UPnP/1.0')).toBe(true);
    expect(isRoku('VLC/3.0.20 LibVLC/3.0.20')).toBe(false);
    expect(isRoku('Brokulator/1.0')).toBe(false);
    expect(isRoku(undefined)).toBe(false);
  });
});

describe('withRokuIssues', () => {
  it('adds the issues after the title', () => {
    expect(withRokuIssues('Film', [])).toBe('Film');
    expect(withRokuIssues('Film', ['HEVC video', 'DTS audio'])).toBe(
      'Film (may not play: HEVC video, DTS audio)',
    );
  });
});
