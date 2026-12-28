import type { SearchResult } from '../../server/search.js';
import { formatBytes } from './format.js';

// Step 6.3: the words on a search result's tile. A closed tile has one line
// of facts and a few tags; "…" opens the rest (as on torrent tiles, 4.6).

// Step 6.1a adds webSeeded: an Internet Archive torrent downloads from
// archive.org, so it has no seeder count and isn't dead for it.
export type Result = SearchResult & { webSeeded?: boolean };

const DAY_MS = 24 * 60 * 60 * 1000;

// "today", "3 days", "2 weeks", "5 months", "2 years": how old a release is.
export function formatAge(
  published: string | null,
  now: number,
): string | null {
  if (published === null) return null;
  const time = Date.parse(published);
  if (Number.isNaN(time)) return null;
  const days = Math.max(0, Math.floor((now - time) / DAY_MS));
  const unit = (count: number, name: string) =>
    `${count} ${name}${count === 1 ? '' : 's'}`;
  if (days < 1) return 'today';
  if (days < 14) return unit(days, 'day');
  if (days < 61) return unit(Math.floor(days / 7), 'week');
  if (days < 730) return unit(Math.floor(days / 30.44), 'month');
  return unit(Math.floor(days / 365.25), 'year');
}

// A result nobody seeds won't download. Web seeded ones always can.
export function isDead(result: Result): boolean {
  return !result.webSeeded && result.seeders === 0;
}

export function seedsText(result: Result): string {
  if (result.webSeeded) return 'Web seeded';
  if (result.seeders === null) return 'Seeds not known';
  if (result.seeders === 0) return 'No seeders';
  return `${result.seeders} ${result.seeders === 1 ? 'seed' : 'seeds'}`;
}

// Where it came from: the indexer for Prowlarr's results, else the source.
export function whereFrom(result: Result): string {
  return result.indexer ?? result.source;
}

// The closed tile's line: size, seeds, age and where it came from.
export function resultFacts(result: Result, now: number): string {
  return [
    result.size === null ? null : formatBytes(result.size),
    seedsText(result),
    formatAge(result.published, now),
    whereFrom(result),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

// A release name's picture size, e.g. "1080p". "4K" and "UHD" are 2160p.
const tag = (pattern: string) =>
  new RegExp(`(?<![a-z0-9])(?:${pattern})(?![a-z0-9])`, 'i');
const QUALITY: [RegExp, string][] = [
  [tag('2160p|4k|uhd'), '2160p'],
  [tag('1080[pi]'), '1080p'],
  [tag('720p'), '720p'],
  [tag('576p|480p|sd'), 'SD'],
];

export function qualityTag(title: string): string | null {
  return QUALITY.find(([pattern]) => pattern.test(title))?.[1] ?? null;
}

export interface ResultTag {
  label: string;
  warning: boolean;
}

// The few plain words the closed tile shows under the facts.
export function resultTags(result: Result): ResultTag[] {
  const tags: ResultTag[] = [];
  const quality = qualityTag(result.title);
  if (quality) tags.push({ label: quality, warning: false });
  if (result.roku.length > 0) {
    tags.push({ label: 'Not for Roku', warning: true });
  }
  return tags;
}

// The open tile's lines.
export function resultDetails(result: Result, now: number): string[] {
  const lines: string[] = [];
  if (result.webSeeded) {
    lines.push('Downloads from the Internet Archive’s own servers');
  } else if (result.seeders !== null || result.leechers !== null) {
    const count = (value: number | null) => (value === null ? '?' : value);
    lines.push(
      `${count(result.seeders)} seeding, ${count(result.leechers)} downloading`,
    );
  }
  if (result.published !== null) {
    const date = new Date(result.published);
    if (!Number.isNaN(date.getTime())) {
      const day = date.toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
      lines.push(`Added ${day} (${formatAge(result.published, now)})`);
    }
  }
  lines.push(
    result.indexer
      ? `From ${result.indexer}, through ${result.source}`
      : `From ${result.source}`,
  );
  if (result.roku.length > 0) {
    lines.push(`Not for Roku: ${result.roku.join(', ')}, by its name`);
  }
  return lines;
}
