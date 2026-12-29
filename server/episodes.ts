// Step 3.14: show, season and episode from a video's path, so a season lists
// in episode order and TVs show "Show S01E02 - Title" rather than the release
// name. Pure, so it is tested on names alone.

export interface Episode {
  // Cleaned show name, e.g. "The Office (US)", or null when the name holds
  // only the episode, e.g. "S01E02.mkv" at the top of the torrent.
  show: string | null;
  season: number;
  episode: number;
  // Last episode of a double episode such as S01E01E02; equal to episode
  // otherwise.
  lastEpisode: number;
  // The episode's own title after the marker, e.g. "Pilot", or null.
  name: string | null;
  // What players show: show, marker and episode title, e.g.
  // "The Office S02E03 - Office Olympics".
  title: string;
}

// SxxEyy, with optional double episodes and separators: S01E02, s1e2,
// S01.E02, S01 E02, S01E01E02, S01E01-E02.
export const SXE =
  /(?<![a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?:(?:[ ._-]?e|-)(\d{1,3}))?(?![0-9])/i;
// 1x02 or 01x02. Two or three episode digits and boundaries on both sides
// keep 1920x1080 and x264 out.
export const NXN = /(?<![a-z0-9])(\d{1,2})x(\d{2,3})(?![a-z0-9])/i;
// Season 1 Episode 2.
export const WORDS =
  /(?<![a-z0-9])season[ ._-]?(\d{1,2})[ ._-]*episode[ ._-]?(\d{1,3})(?![0-9])/i;
// A season folder: "Season 2", "S02" or "Series 2".
const SEASON_FOLDER = /^(?:season|series|s)[ ._-]?(\d{1,2})$/i;
// An episode in a season folder's file: "E03", "Ep 3", "Episode 3" or a
// leading "03 - Title".
const FOLDER_EPISODE =
  /(?:(?<![a-z0-9])(?:e|ep|episode)[ ._-]?(\d{1,3})(?![0-9]))|^(\d{1,3})(?=[ ._-])/i;
// Where release details start, ending the show or episode title: a
// resolution, source, codec or tag such as 1080p, WEB-DL, x264 or REPACK.
export const RELEASE_TAG =
  /(?<![a-z0-9])(?:\d{3,4}p|4k|uhd|hdr|web(?:-?dl|-?rip)?|hdtv|bluray|blu-ray|brrip|bdrip|dvdrip|xvid|divx|[xh][ .]?26[45]|hevc|avc|aac|ac3|ddp?5[ .]1|proper|repack|internal|amzn|nf|dsnp|hulu)(?![a-z0-9])/i;
// A season-pack name with no episode: "Show S01" or "Show Season 1".
export const SEASON_ONLY =
  /(?<![a-z0-9])(?:s|season[ ._-]?)(\d{1,2})(?![a-z0-9])/i;

function withoutExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

// Dots and underscores as spaces, release details and the group cut off,
// and no separators left at either end. Null when nothing readable is left.
export function clean(text: string): string | null {
  let result = text.replace(/[._]+/g, ' ');
  const tag = RELEASE_TAG.exec(result);
  if (tag) result = result.slice(0, tag.index);
  result = result
    .replace(/[[(]\s*$/, '')
    .replace(/^[\s\-–:]+|[\s\-–:[(]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return /\p{L}/u.test(result) ? result : null;
}

function marker(season: number, episode: number, last: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const range = last !== episode ? `-E${pad(last)}` : '';
  return `S${pad(season)}E${pad(episode)}${range}`;
}

function episodeFrom(
  show: string | null,
  season: number,
  episode: number,
  last: number,
  name: string | null,
): Episode {
  const lastEpisode = Math.max(last, episode);
  const title = [show, marker(season, episode, lastEpisode)]
    .filter(Boolean)
    .join(' ');
  return {
    show,
    season,
    episode,
    lastEpisode,
    name,
    title: name ? `${title} - ${name}` : title,
  };
}

// A show's name, with a year at its end in brackets: "Doctor Who 2005"
// becomes "Doctor Who (2005)", which still tells remakes apart.
function showName(text: string): string | null {
  const show = clean(text);
  return show?.replace(/ ((?:19|20)\d\d)$/, ' ($1)') ?? null;
}

// The show's name from the folders above the file, nearest first, skipping
// season folders: "The Office S02 1080p/E03.mkv" gives "The Office".
function showFromFolders(folders: readonly string[]): string | null {
  for (const folder of folders.toReversed()) {
    if (SEASON_FOLDER.test(folder.trim())) continue;
    const text = folder.replace(/[._]+/g, ' ');
    const season = SEASON_ONLY.exec(text);
    const show = showName(season ? text.slice(0, season.index) : text);
    if (show) return show;
  }
  return null;
}

// The episode a video's path names, or null for anything that isn't one,
// such as a film. path is relative to the torrent, with / between folders.
export function parseEpisode(path: string): Episode | null {
  const parts = path.split('/');
  const file = withoutExtension(parts.at(-1) ?? path);
  const folders = parts.slice(0, -1);

  const match = SXE.exec(file) ?? NXN.exec(file) ?? WORDS.exec(file);
  if (match) {
    const season = Number(match[1]);
    const episode = Number(match[2]);
    const last = match[3] ? Number(match[3]) : episode;
    const show =
      showName(file.slice(0, match.index)) ?? showFromFolders(folders);
    const name = clean(file.slice(match.index + match[0].length));
    return episodeFrom(show, season, episode, last, name);
  }

  // "Season 2/03 - Title.mkv" or "Show S02/Show.E03.mkv": the season from
  // the folder, the episode from the file.
  const folder = (folders.at(-1) ?? '').trim();
  const season =
    SEASON_FOLDER.exec(folder) ??
    SEASON_ONLY.exec(folder.replace(/[._]+/g, ' '));
  if (!season) return null;
  const inFile = FOLDER_EPISODE.exec(file);
  if (!inFile) return null;
  const episode = Number(inFile[1] ?? inFile[2]);
  return episodeFrom(
    showName(file.slice(0, inFile.index)) ?? showFromFolders(folders),
    Number(season[1]),
    episode,
    episode,
    clean(file.slice(inFile.index + inFile[0].length)),
  );
}

const showOrder = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

// Episodes in watching order: by show, then season, then episode. Shows
// without a name sort first, so a torrent's own episodes stay together.
export function compareEpisodes(a: Episode, b: Episode): number {
  return (
    showOrder.compare(a.show ?? '', b.show ?? '') ||
    a.season - b.season ||
    a.episode - b.episode
  );
}
