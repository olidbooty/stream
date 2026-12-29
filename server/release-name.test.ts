import { describe, expect, it } from 'vitest';
import { parseRelease, workKey } from './release-name.js';

describe('parseRelease', () => {
  it.each([
    [
      'Blade.Runner.2049.2017.1080p.BluRay.x264-SPARKS',
      'Blade Runner 2049',
      2017,
    ],
    [
      '2001.A.Space.Odyssey.1968.REMASTERED.1080p',
      '2001 A Space Odyssey',
      1968,
    ],
    ['[YTS.MX] Dune Part Two (2024) [1080p] [WEBRip]', 'Dune Part Two', 2024],
    ['www.Torrenting.com - Inception.2010.720p', 'Inception', 2010],
    ['1917 (2019) 2160p UHD', '1917', 2019],
    ['Oppenheimer 2023 IMAX 2160p', 'Oppenheimer', 2023],
    ['The Matrix 1999', 'The Matrix', 1999],
    ['Some.Movie.HDRip.XviD', 'Some Movie', null],
  ])('reads the film in %s', (name, title, year) => {
    expect(parseRelease(name)).toEqual({
      kind: 'film',
      title,
      year,
      season: null,
      episode: null,
    });
  });

  it.each([
    ['The.Office.US.S02E03.720p.WEB-DL.x264-GRP', 'The Office US', null, 2, 3],
    ['Doctor.Who.2005.S01.1080p.BluRay', 'Doctor Who', 2005, 1, null],
    [
      'The Office (US) Season 1-9 Complete 1080p',
      'The Office (US)',
      null,
      1,
      null,
    ],
    ['Breaking Bad Complete Series 1080p', 'Breaking Bad', null, null, null],
    ['Show 1x05 HDTV', 'Show', null, 1, 5],
    ['Show.S01-S03.1080p', 'Show', null, 1, null],
  ])('reads the show in %s', (name, title, year, season, episode) => {
    expect(parseRelease(name)).toEqual({
      kind: 'show',
      title,
      year,
      season,
      episode,
    });
  });

  it('gives null for names that are no film or show', () => {
    expect(parseRelease('debian-12.1.0-amd64-DVD-1.iso')).toBeNull();
    expect(parseRelease('Night of the Living Dead')).toBeNull();
    expect(parseRelease('S01E02.mkv')).toBeNull();
    expect(parseRelease('')).toBeNull();
  });

  it('takes a plain title as a film for the Internet Archive', () => {
    expect(
      parseRelease('Night of the Living Dead', { plain: true }),
    ).toMatchObject({
      kind: 'film',
      title: 'Night of the Living Dead',
      year: null,
    });
    expect(
      parseRelease('Night of the Living Dead (1968)', { plain: true }),
    ).toMatchObject({ title: 'Night of the Living Dead', year: 1968 });
  });

  it('ignores years outside 1900 to a couple of years from now', () => {
    expect(parseRelease('Film.1850.1080p')).toMatchObject({ year: null });
  });
});

describe('workKey', () => {
  it('ignores case, accents and punctuation', () => {
    const a = parseRelease('The.Office.(US).S01E01.mkv');
    const b = parseRelease('the office us s02 720p');
    expect(a && workKey(a)).toBe('show:the office us');
    expect(b && workKey(b)).toBe('show:the office us');
    expect(
      workKey({ kind: 'film', title: 'Amélie & Friends', year: 2001 }),
    ).toBe('film:amelie and friends:2001');
  });

  it('keeps remakes apart by year', () => {
    expect(workKey({ kind: 'film', title: 'Dune', year: 1984 })).not.toBe(
      workKey({ kind: 'film', title: 'Dune', year: 2021 }),
    );
  });
});
