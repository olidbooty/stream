import type { PosterAnswer } from '../../server/posters.js';
import type { SearchWork } from '../../server/search.js';
import type { Result } from './search-text.js';

// Step 6.9: the Search page's results by film or show (Decision #50). One
// item per film or show, in the order of its best result, with its
// versions inside in the server's order (best seeded first). A result whose
// name reads as no film or show stays on its own.

export type SearchItem =
  | { type: 'group'; key: string; work: SearchWork; results: Result[] }
  | { type: 'result'; key: string; result: Result };

// Versions a closed group shows; "more versions" opens the rest.
export const VERSIONS_SHOWN = 3;

export function groupResults(results: readonly Result[]): SearchItem[] {
  // The years each title has, so a name with no year joins the group of
  // the same title when there is only one.
  const years = new Map<string, Set<string>>();
  for (const { work } of results) {
    if (!work || work.year === null) continue;
    const keys = years.get(work.titleKey) ?? new Set();
    keys.add(work.key);
    years.set(work.titleKey, keys);
  }
  const items: SearchItem[] = [];
  const groups = new Map<string, Extract<SearchItem, { type: 'group' }>>();
  for (const result of results) {
    const { work } = result;
    if (!work) {
      items.push({ type: 'result', key: result.id, result });
      continue;
    }
    const withYear = years.get(work.titleKey);
    const key =
      work.year === null && withYear?.size === 1 ? [...withYear][0] : work.key;
    const group = groups.get(key);
    if (group) {
      group.results.push(result);
      continue;
    }
    const item = { type: 'group' as const, key, work, results: [result] };
    groups.set(key, item);
    items.push(item);
  }
  // A group's work is that of its first version with a year, if any.
  for (const group of groups.values()) {
    const dated = group.results.find((result) => result.work?.year !== null);
    if (dated?.work) group.work = dated.work;
  }
  return items;
}

// What the group's heading says: the database's title when it found one,
// else the cleaned name.
export function groupTitle(work: SearchWork, poster: PosterAnswer | null) {
  return poster?.poster?.title ?? work.title;
}

// "Film · 2017 · 4 versions", "Show · Season 2 · 1 version".
export function groupFacts(
  work: SearchWork,
  results: readonly Result[],
  poster: PosterAnswer | null,
): string {
  const year = poster?.poster?.year ?? work.year;
  const seasons = new Set(
    results
      .map((result) => result.work?.season)
      .filter((season): season is number => typeof season === 'number'),
  );
  const season =
    work.kind === 'show' && seasons.size === 1
      ? `Season ${[...seasons][0]}`
      : null;
  const count = `${results.length} ${results.length === 1 ? 'version' : 'versions'}`;
  return [work.kind === 'film' ? 'Film' : 'Show', year, season, count]
    .filter((part) => part !== null && part !== undefined)
    .join(' · ');
}

// The letter a group without a poster shows in its place.
export function initial(title: string): string {
  const letter = title.replace(/^(?:the|a|an)\s+/i, '').match(/[\p{L}\p{N}]/u);
  return letter ? letter[0].toUpperCase() : '?';
}
