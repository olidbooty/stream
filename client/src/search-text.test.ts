import { describe, expect, it } from 'vitest';
import { SAMPLE_NOW, sampleResult } from './sample-data.js';
import {
  formatAge,
  isDead,
  qualityTag,
  resultDetails,
  resultFacts,
  resultTags,
  seedsText,
} from './search-text.js';

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(SAMPLE_NOW - days * DAY).toISOString();

describe('formatAge', () => {
  it.each([
    [0.2, 'today'],
    [1, '1 day'],
    [13, '13 days'],
    [14, '2 weeks'],
    [70, '2 months'],
    [800, '2 years'],
  ])('%s days old reads %s', (days, text) => {
    expect(formatAge(ago(days), SAMPLE_NOW)).toBe(text);
  });

  it('says nothing when the source gave no date', () => {
    expect(formatAge(null, SAMPLE_NOW)).toBeNull();
    expect(formatAge('soon', SAMPLE_NOW)).toBeNull();
  });

  it('reads a date a little ahead of the clock as today', () => {
    expect(formatAge(ago(-0.5), SAMPLE_NOW)).toBe('today');
  });
});

describe('seeds', () => {
  it('counts seeders, or says why there is no count', () => {
    expect(seedsText(sampleResult({ seeders: 1 }))).toBe('1 seed');
    expect(seedsText(sampleResult({ seeders: 12 }))).toBe('12 seeds');
    expect(seedsText(sampleResult({ seeders: 0 }))).toBe('No seeders');
    expect(seedsText(sampleResult({ seeders: null }))).toBe('Seeds not known');
    expect(seedsText(sampleResult({ seeders: null, webSeeded: true }))).toBe(
      'Web seeded',
    );
  });

  it('greys only results nobody seeds', () => {
    expect(isDead(sampleResult({ seeders: 0 }))).toBe(true);
    expect(isDead(sampleResult({ seeders: null }))).toBe(false);
    expect(isDead(sampleResult({ seeders: 0, webSeeded: true }))).toBe(false);
  });
});

describe('resultFacts', () => {
  it('puts size, seeds, age and indexer on one line', () => {
    expect(resultFacts(sampleResult(), SAMPLE_NOW)).toBe(
      '2.4 GB · 152 seeds · 3 days · Some Indexer',
    );
  });

  it('leaves out what the source did not say', () => {
    expect(
      resultFacts(
        sampleResult({
          size: null,
          published: null,
          indexer: null,
          source: 'Internet Archive',
          seeders: null,
          webSeeded: true,
        }),
        SAMPLE_NOW,
      ),
    ).toBe('Web seeded · Internet Archive');
  });
});

describe('tags', () => {
  it.each([
    ['Film.2026.2160p.WEB', '2160p'],
    ['Film 2026 4K HDR', '2160p'],
    ['Film.2026.1080p.x264', '1080p'],
    ['Show.S01E02.720p.HDTV', '720p'],
    ['Film.2026.480p', 'SD'],
    ['Film (1950)', null],
    // Part of a longer word or number doesn't count.
    ['Film.21080p', null],
  ])('%s is %s', (title, tag) => {
    expect(qualityTag(title)).toBe(tag);
  });

  it('marks results a Roku probably cannot play', () => {
    expect(
      resultTags(
        sampleResult({ title: 'Film.1080p.x265', roku: ['HEVC video'] }),
      ),
    ).toEqual([
      { label: '1080p', warning: false },
      { label: 'Not for Roku', warning: true },
    ]);
    expect(resultTags(sampleResult({ title: 'Film' }))).toEqual([]);
  });
});

describe('resultDetails', () => {
  it('spells out counts, date, where from and the Roku reasons', () => {
    const lines = resultDetails(
      sampleResult({ roku: ['HEVC video', 'DTS audio'] }),
      SAMPLE_NOW,
    );
    expect(lines[0]).toBe('152 seeding, 31 downloading');
    expect(lines[1]).toMatch(/^Added .*2026 \(3 days\)$/);
    expect(lines.slice(2)).toEqual([
      'From Some Indexer, through Prowlarr',
      'Not for Roku: HEVC video, DTS audio, by its name',
    ]);
  });

  it('says where a web seeded result downloads from', () => {
    expect(
      resultDetails(
        sampleResult({
          webSeeded: true,
          seeders: null,
          leechers: null,
          published: null,
          indexer: null,
          source: 'Internet Archive',
        }),
        SAMPLE_NOW,
      ),
    ).toEqual([
      'Downloads from the Internet Archive’s own servers',
      'From Internet Archive',
    ]);
  });
});
