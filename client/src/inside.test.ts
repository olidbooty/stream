import { describe, expect, it } from 'vitest';
import {
  codecLabel,
  durationLabel,
  insideText,
  languageLabel,
  resolutionLabel,
} from './inside.js';
import { sampleInspection, sampleTrack } from './sample-data.js';

describe('labels', () => {
  it('names codecs, with the 10-bit variants', () => {
    expect(codecLabel('h264', 'High')).toBe('H.264');
    expect(codecLabel('h264', 'High 10')).toBe('H.264 10-bit');
    expect(codecLabel('hevc', 'Main 10')).toBe('HEVC 10-bit');
    expect(codecLabel('ac3')).toBe('Dolby Digital');
    expect(codecLabel('pcm_s16le')).toBe('PCM');
    expect(codecLabel('cinepak')).toBe('CINEPAK');
  });

  it('names languages from 3-letter codes and BCP 47 tags', () => {
    expect(languageLabel('eng')).toBe('English');
    expect(languageLabel('fre')).toBe('French');
    expect(languageLabel('pt-BR')).toBe('Brazilian Portuguese');
    expect(languageLabel('qqq')).toBe('qqq');
  });

  it('names a letterboxed film by its width', () => {
    expect(resolutionLabel(1920, 800)).toBe('1080p');
    expect(resolutionLabel(3840, 1600)).toBe('4K');
    expect(resolutionLabel(1280, 534)).toBe('720p');
    expect(resolutionLabel(640, 360)).toBe('360p');
    expect(resolutionLabel(null, 360)).toBeNull();
  });

  it('rounds running times to minutes', () => {
    expect(durationLabel(42)).toBe('42 s');
    expect(durationLabel(2_820)).toBe('47 min');
    expect(durationLabel(8_040)).toBe('2 h 14 min');
    expect(durationLabel(7_200)).toBe('2 h');
  });
});

describe('insideText', () => {
  it('lists picture, sound and subtitles as plain facts', () => {
    const text = insideText(
      sampleInspection({
        mainVideos: 8,
        video: {
          index: 0,
          check: 'done',
          duration: 2_820,
          tracks: [
            sampleTrack({
              type: 'video',
              codec: 'hevc',
              profile: 'Main 10',
              width: 1920,
              height: 1080,
            }),
            sampleTrack({ codec: 'eac3', channels: 6, language: 'eng' }),
            sampleTrack({ codec: 'aac', channels: 2, language: 'jpn' }),
            sampleTrack({ type: 'subtitle', codec: 'subrip', language: 'eng' }),
            sampleTrack({ type: 'subtitle', codec: 'subrip', language: 'eng' }),
            sampleTrack({
              type: 'subtitle',
              codec: 'subrip',
              language: 'eng',
              forced: true,
            }),
            sampleTrack({ type: 'subtitle', codec: 'subrip' }),
          ],
        },
      }),
    );

    expect(text).toEqual({
      warnings: [],
      summary: '1080p · HEVC 10-bit · 47 min',
      details: [
        'About the first of its 8 videos.',
        'Audio: English (Dolby Digital Plus 5.1), Japanese (AAC stereo)',
        'Subtitles in the file: English, English (forced), 1 more. They show in VLC, not in the browser.',
      ],
    });
  });

  it("says when it is checking or couldn't check, never as a warning", () => {
    const video = { index: 0, duration: null, tracks: [] };
    expect(
      insideText(sampleInspection({ video: { ...video, check: 'checking' } })),
    ).toEqual({
      warnings: [],
      summary: "Checking what's in the video…",
      details: [],
    });
    expect(
      insideText(sampleInspection({ video: { ...video, check: 'unknown' } })),
    ).toEqual({
      warnings: [],
      summary: "Couldn't check the video yet",
      details: [],
    });
    expect(
      insideText(
        sampleInspection({ video: { ...video, check: 'unsupported' } }),
      ),
    ).toEqual({ warnings: [], summary: null, details: [] });
  });

  it('keeps warnings apart from notes', () => {
    const text = insideText(
      sampleInspection({
        warnings: [
          {
            kind: 'noVideo',
            level: 'note',
            short: 'No video files',
            message: 'No video files in this torrent.',
          },
          {
            kind: 'program',
            level: 'warning',
            short: 'Contains a program',
            message: 'Contains a program: a.exe.',
          },
        ],
        video: null,
      }),
    );
    expect(text).toEqual({
      warnings: [
        { short: 'Contains a program', message: 'Contains a program: a.exe.' },
      ],
      summary: 'No video files in this torrent.',
      details: [],
    });
  });

  it('says so when a video has no sound', () => {
    const text = insideText(
      sampleInspection({
        video: {
          index: 0,
          check: 'done',
          duration: null,
          tracks: [
            sampleTrack({
              type: 'video',
              codec: 'vp9',
              width: 640,
              height: 360,
            }),
          ],
        },
      }),
    );
    expect(text.summary).toBe('360p · VP9');
    expect(text.details).toEqual(['No sound track']);
  });
});
