import { describe, expect, it } from 'vitest';
import { compareEpisodes, parseEpisode } from './episodes.js';

describe('parseEpisode', () => {
  it.each([
    [
      'The.Office.US.S02E03.Office.Olympics.720p.WEB-DL.x264-GRP.mkv',
      'The Office US S02E03 - Office Olympics',
    ],
    ['Show.Name.s1e2.mkv', 'Show Name S01E02'],
    ['Show Name - S01 E02 - Title.mp4', 'Show Name S01E02 - Title'],
    ['Show.S01.E02.1080p.mkv', 'Show S01E02'],
    ['Show (2005) - 1x02 - The Return.avi', 'Show (2005) S01E02 - The Return'],
    ['Show.Season.3.Episode.12.mkv', 'Show S03E12'],
    ['Show.S01E01E02.mkv', 'Show S01E01-E02'],
    ['Show.S01E01-E02.Pilot.mkv', 'Show S01E01-E02 - Pilot'],
    ['Show.S10E100.HDTV.mkv', 'Show S10E100'],
    ['Made.Up.Show.2005.S01E01.Rose.mkv', 'Made Up Show (2005) S01E01 - Rose'],
  ])('reads %s', (path, title) => {
    expect(parseEpisode(path)?.title).toBe(title);
  });

  it('gives the show, season, episode and title apart', () => {
    expect(parseEpisode('Show.S01E01E02.Pilot.mkv')).toEqual({
      show: 'Show',
      season: 1,
      episode: 1,
      lastEpisode: 2,
      name: 'Pilot',
      title: 'Show S01E01-E02 - Pilot',
    });
  });

  it('takes the show from the folders when the file name has none', () => {
    expect(parseEpisode('The.Show.S02.1080p.WEB/S02E05.mkv')?.title).toBe(
      'The Show S02E05',
    );
    expect(parseEpisode('The Show/Season 2/S02E05.mkv')?.title).toBe(
      'The Show S02E05',
    );
  });

  it('takes the season from a season folder', () => {
    expect(parseEpisode('The Show/Season 2/03 - Title.mkv')).toMatchObject({
      show: 'The Show',
      season: 2,
      episode: 3,
      name: 'Title',
    });
    expect(parseEpisode('The Show/S02/Episode 4.mkv')?.title).toBe(
      'The Show S02E04',
    );
    expect(parseEpisode('Show S01/Show.E02.mp4')?.title).toBe('Show S01E02');
  });

  it('has no show when nothing names one', () => {
    expect(parseEpisode('S01E02.mkv')).toMatchObject({
      show: null,
      title: 'S01E02',
    });
  });

  it.each([
    'Sintel.mp4',
    'Movie.2010.1080p.x264.mkv',
    'Movie.1920x1080.mkv',
    'Big Buck Bunny 2008/bunny.mp4',
    'Episode 10.mp4',
    'Film/CD1/film.avi',
    'Season 1/poster.mkv',
    'Resampled.mp4',
  ])('finds no episode in %s', (path) => {
    expect(parseEpisode(path)).toBeNull();
  });
});

describe('compareEpisodes', () => {
  const episode = (path: string) => {
    const result = parseEpisode(path);
    if (!result) throw new Error(`no episode in ${path}`);
    return result;
  };

  it('orders by show, then season, then episode', () => {
    const paths = [
      'B.S01E01.mkv',
      'A.S02E01.mkv',
      'A.S01E10.mkv',
      'A.S01E02.mkv',
    ];
    const sorted = paths
      .map(episode)
      .toSorted(compareEpisodes)
      .map((each) => each.title);

    expect(sorted).toEqual(['A S01E02', 'A S01E10', 'A S02E01', 'B S01E01']);
  });

  it('ignores case and dots in show names', () => {
    expect(
      compareEpisodes(
        episode('the.show.S01E01.mkv'),
        episode('The Show S01E01.mkv'),
      ),
    ).toBe(0);
  });
});
