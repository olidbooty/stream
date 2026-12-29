import {
  clean,
  NXN,
  RELEASE_TAG,
  SEASON_ONLY,
  SXE,
  WORDS,
} from './episodes.js';

// Step 6.9: the film or show a search result's name is a version of, so the
// Search page can show one poster and a clean title per film or show and
// list its versions underneath (Decision #50). Pure, so it is tested on
// names alone; 3.14's episode parsing (episodes.ts) reads the show part.

export type WorkKind = 'film' | 'show';

export interface Work {
  kind: WorkKind;
  // Clean, as people write it: "Blade Runner 2049", "The Office US".
  title: string;
  // A film's release year or the year a show's name carries; null when the
  // name has none.
  year: number | null;
  // For a show, the season and episode the name gives; null for a whole
  // show or a film.
  season: number | null;
  episode: number | null;
}

export interface ParseOptions {
  // The source's titles are already a work's name, not a release name (the
  // Internet Archive's), so a name with no year or release tag still counts
  // as a film.
  plain?: boolean;
}

// Site and group prefixes: "[YTS.MX] ", "www.Torrenting.com - ".
const PREFIX =
  /^(?:\s*(?:\[[^\]]*\]|【[^】]*】|www\.[a-z0-9-]+\.[a-z]{2,}(?:\s*-\s*)?)\s*)+/i;
const EXTENSION = /\.(?:mkv|mp4|m4v|avi|mov|wmv|webm|ts|mpg|mpeg|torrent)$/i;
// A release year, bare or in brackets, not part of a longer number.
const YEAR = /(?<![a-z0-9])[([]?((?:19|20)\d\d)[)\]]?(?![a-z0-9])/gi;
// A show's name ending in its year: "Doctor Who 2005" or "Doctor Who (2005)".
const TRAILING_YEAR = /\s*[([]?((?:19|20)\d\d)[)\]]?$/;
// A season range or a whole series: "S01-S03", "Seasons 1-3", "Complete Series".
const SEASONS =
  /(?<![a-z0-9])(?:s(\d{1,2})\s?-\s?s?\d{1,2}|seasons?\s?(\d{1,2})\s?(?:-|to)\s?\d{1,2}|(?:the\s)?complete\sseries)(?![a-z0-9])/i;

// Release details 3.14's list leaves out, as they seldom name an episode.
const MORE_TAGS =
  /(?<![a-z0-9])(?:hdrip|hd-?rip|dvdscr|hdcam|cam|telesync|hdts|remux|10bit|imax|remastered|extended|unrated|dubbed|multi|complete)(?![a-z0-9])/i;

const MIN_YEAR = 1900;
const MAX_YEAR = new Date().getFullYear() + 2;

function validYear(year: number): boolean {
  return year >= MIN_YEAR && year <= MAX_YEAR;
}

// Dots and underscores as spaces, the site prefix and extension gone.
function spaced(name: string): string {
  return name
    .replace(EXTENSION, '')
    .replace(PREFIX, '')
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// The first release tag: where the title ends.
function firstTag(text: string): number | null {
  const found = [RELEASE_TAG.exec(text), MORE_TAGS.exec(text)]
    .filter((match) => match !== null)
    .map((match) => match.index);
  return found.length > 0 ? Math.min(...found) : null;
}

// clean(), but a title of digits alone is kept too: "1917".
function titleOf(text: string): string | null {
  const title = clean(text);
  if (title) return title;
  const digits = text.replace(/[\s\-–:[(]+$/, '').trim();
  return /^\d{1,4}$/.test(digits) ? digits : null;
}

// A show's name with any year at its end taken apart.
function showTitle(
  text: string,
): { title: string; year: number | null } | null {
  const name = clean(text);
  if (!name) return null;
  const year = TRAILING_YEAR.exec(name);
  if (year && validYear(Number(year[1]))) {
    const title = clean(name.slice(0, year.index));
    if (title) return { title, year: Number(year[1]) };
  }
  return { title: name, year: null };
}

function show(
  text: string,
  season: number | null,
  episode: number | null,
): Work | null {
  const name = showTitle(text);
  return name ? { kind: 'show', ...name, season, episode } : null;
}

// The film's year: the last year before the release details that has a
// title before it, so "2001 A Space Odyssey 1968" and "Blade Runner 2049
// 2017" read right.
function film(text: string): Work | null {
  const tag = firstTag(text);
  const head = tag === null ? text : text.slice(0, tag);
  let found: { title: string; year: number } | null = null;
  for (const match of head.matchAll(YEAR)) {
    const year = Number(match[1]);
    if (!validYear(year) || match.index === 0) continue;
    const title = titleOf(head.slice(0, match.index));
    if (title) found = { title, year };
  }
  if (found) return { kind: 'film', ...found, season: null, episode: null };
  if (tag === null) return null;
  const title = clean(head);
  return title
    ? { kind: 'film', title, year: null, season: null, episode: null }
    : null;
}

// The film or show a result's name is a version of, or null when the name
// doesn't read as one (e.g. "debian-12.1.0-amd64-DVD-1.iso").
export function parseRelease(
  name: string,
  { plain = false }: ParseOptions = {},
): Work | null {
  const text = spaced(name);
  if (!text) return null;

  const episode = SXE.exec(text) ?? NXN.exec(text) ?? WORDS.exec(text);
  if (episode) {
    return show(
      text.slice(0, episode.index),
      Number(episode[1]),
      Number(episode[2]),
    );
  }
  const seasons = SEASONS.exec(text);
  if (seasons) {
    const first = seasons[1] ?? seasons[2];
    return show(
      text.slice(0, seasons.index),
      first ? Number(first) : null,
      null,
    );
  }
  const season = SEASON_ONLY.exec(text);
  if (season) {
    return show(text.slice(0, season.index), Number(season[1]), null);
  }

  const found = film(text);
  if (found || !plain) return found;
  // The Internet Archive's own titles: "Night of the Living Dead (1968)".
  const named = showTitle(text);
  return named ? { kind: 'film', ...named, season: null, episode: null } : null;
}

// What results of the same film or show share, ignoring case, accents and
// punctuation: "film:blade runner 2049:2017", "show:the office us". A year
// keeps remakes apart; the page puts a name with no year with the same
// title's group (search-groups.ts).
export function workKey(work: Pick<Work, 'kind' | 'title' | 'year'>): string {
  const title = work.title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return work.year !== null
    ? `${work.kind}:${title}:${work.year}`
    : `${work.kind}:${title}`;
}
