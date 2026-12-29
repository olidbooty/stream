import { describe, expect, it } from 'vitest';
import { sampleResult, sampleWork } from './sample-data.js';
import { groupFacts, groupResults, initial } from './search-groups.js';

const FILM = sampleWork('film', 'Dune', 2021);
const OLD_FILM = sampleWork('film', 'Dune', 1984);
const NO_YEAR = sampleWork('film', 'Dune', null);
const SHOW = sampleWork('show', 'Made Up Show', null, 2);

describe('groupResults', () => {
  it('puts versions of one film together, in the order of its best', () => {
    const items = groupResults([
      sampleResult({ id: 'a', work: FILM }),
      sampleResult({ id: 'b', work: SHOW }),
      sampleResult({ id: 'c', work: FILM }),
      sampleResult({ id: 'd', work: null }),
    ]);
    expect(
      items.map((item) =>
        item.type === 'group'
          ? item.results.map((result) => result.id)
          : item.result.id,
      ),
    ).toEqual([['a', 'c'], ['b'], 'd']);
  });

  it('keeps remakes apart and puts a name with no year with the only year', () => {
    const one = groupResults([
      sampleResult({ id: 'a', work: NO_YEAR }),
      sampleResult({ id: 'b', work: FILM }),
    ]);
    expect(one).toHaveLength(1);
    // The group takes the year from a version that has one.
    expect(one[0].type === 'group' && one[0].work.year).toBe(2021);

    const two = groupResults([
      sampleResult({ id: 'a', work: FILM }),
      sampleResult({ id: 'b', work: OLD_FILM }),
      sampleResult({ id: 'c', work: NO_YEAR }),
    ]);
    expect(two).toHaveLength(3);
  });
});

describe('groupFacts', () => {
  it('says the kind, year, season and how many versions', () => {
    const results = [
      sampleResult({ work: SHOW }),
      sampleResult({ work: SHOW }),
    ];
    expect(groupFacts(SHOW, results, null)).toBe(
      'Show · Season 2 · 2 versions',
    );
    expect(
      groupFacts(FILM, [sampleResult({ work: FILM })], {
        poster: { title: 'Dune', year: 2021, image: null, from: 'TMDB' },
        reason: null,
        off: false,
      }),
    ).toBe('Film · 2021 · 1 version');
  });
});

describe('initial', () => {
  it('skips "The" and "A"', () => {
    expect(initial('The Office')).toBe('O');
    expect(initial('a quiet place')).toBe('Q');
    expect(initial('1917')).toBe('1');
    expect(initial('…')).toBe('?');
  });
});
