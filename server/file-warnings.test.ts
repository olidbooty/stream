import { describe, expect, it } from 'vitest';
import { fileWarnings } from './file-warnings.js';

const files = (...paths: string[]) =>
  paths.map((path) => ({ path, length: 1000 }));
const kinds = (...paths: string[]) =>
  fileWarnings(files(...paths)).map((warning) => warning.kind);

describe('fileWarnings', () => {
  it('says nothing about an ordinary film', () => {
    expect(
      fileWarnings(
        files('Film/Film.2026.1080p.mkv', 'Film/Film.en.srt', 'Film/info.nfo'),
      ),
    ).toEqual([]);
  });

  it('names a program dressed up as a video', () => {
    expect(fileWarnings(files('Film/Film.2026.1080p.mkv.exe'))).toEqual([
      {
        kind: 'disguised',
        level: 'warning',
        short: 'A program posing as a video',
        message:
          "A program named like a video: Film.2026.1080p.mkv.exe. Don't open it.",
      },
      {
        kind: 'noVideo',
        level: 'note',
        short: 'No video files',
        message: 'No video files in this torrent.',
      },
    ]);
  });

  it('calls a codec or player program an installer, and lists other programs', () => {
    expect(
      kinds('Film/Film.mp4', 'Film/Codec Setup.exe', 'Film/Player.dmg'),
    ).toEqual(['codecInstaller']);
    expect(kinds('Film/Film.mp4', 'Film/crack.bat')).toEqual(['program']);
    // A software torrent's installer is just a program.
    expect(kinds('App/Setup.exe')).toEqual(['program', 'noVideo']);
  });

  it('lists at most three names', () => {
    const [warning] = fileWarnings(
      files('a.mp4', '1.exe', '2.exe', '3.exe', '4.exe', '5.exe'),
    );
    expect(warning.message).toBe(
      "Contains a program: 1.exe, 2.exe, 3.exe and 2 more. stream never runs it, but don't open it on your computer.",
    );
  });

  it('warns about archives with no video, but not archives next to one', () => {
    expect(kinds('Film/film.rar', 'Film/film.r00', 'Film/film.r01')).toEqual([
      'archivesOnly',
    ]);
    expect(kinds('Film/film.mkv', 'Film/subs.zip')).toEqual([]);
  });

  it('notes a torrent with no video as a plain fact', () => {
    expect(fileWarnings(files('Album/01.flac', 'Album/02.flac'))).toEqual([
      {
        kind: 'noVideo',
        level: 'note',
        short: 'No video files',
        message: 'No video files in this torrent.',
      },
    ]);
    expect(fileWarnings([])).toEqual([]);
  });

  it('warns when every video is a sample', () => {
    expect(kinds('Film/Sample/film-sample.mkv')).toEqual(['sampleOnly']);
    expect(kinds('Film/film.mkv', 'Film/Sample/film-sample.mkv')).toEqual([]);
    // "Resampled" isn't a sample.
    expect(kinds('Resampled.mkv')).toEqual([]);
  });
});
