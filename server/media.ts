// Decides which files in a torrent are worth playing (Decision #3). Pure, so
// it is tested without a client or a swarm.
//
// Classification is by file extension only. The container doesn't settle
// whether a browser can decode what's inside (HEVC in .mp4 often fails, H.264
// in .mkv often plays), so "video" means "should play" and
// "video-may-not-play" means "worth trying". Codec checks come with 4.1.

import { compareEpisodes, type Episode, parseEpisode } from './episodes.js';

// 'video': should play in current browsers. 'video-may-not-play': video in a
// container browsers don't promise to support. 'subtitle': a text track 3.4
// could attach to the <video>.
export type MediaKind = 'video' | 'video-may-not-play' | 'subtitle' | 'other';

// The containers every current browser plays. .m4v is MP4 under another name.
const PLAYABLE_VIDEO = new Set(['mp4', 'm4v', 'webm']);

// Video containers browsers may refuse. .mkv and .mov often play in Chrome
// when they hold H.264 or VP9. .ogv is here too: Safari has never played Ogg
// and Chrome has deprecated Theora.
const OTHER_VIDEO = new Set([
  '3g2',
  '3gp',
  'asf',
  'avi',
  'divx',
  'f4v',
  'flv',
  'm2ts',
  'mkv',
  'mov',
  'mpeg',
  'mpg',
  'mts',
  'ogm',
  'ogv',
  'rm',
  'rmvb',
  'ts',
  'vob',
  'wmv',
]);

// WebVTT plays as a <track> as is; SRT needs converting first.
const SUBTITLES = new Set(['vtt', 'srt']);

// "sample" or "samples" as a word in the name or a folder, e.g.
// "Movie.Sample.mkv" or "Sample/movie.mkv", but not "Resampled".
const SAMPLE = /(^|[^a-z0-9])samples?([^a-z0-9]|$)/i;

// A sample is cut from the main video, so it's far smaller. Without the size
// check a film whose title contains "Sample" would be skipped.
const SAMPLE_MAX_FRACTION = 0.25;

// Videos at least this share of the largest one count as main features: both
// halves of a CD1/CD2 film, every episode of a season (even next to a
// double-length finale), two encodes of a film. Trailers and most extras fall
// below it.
const MAIN_MIN_FRACTION = 1 / 3;

// Numeric-aware, so "Episode 2" sorts before "Episode 10". A fixed locale keeps
// the order the same on every server.
const pathOrder = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

export interface MediaFileInput {
  index: number;
  name: string;
  path: string;
  length: number;
}

export interface FileMedia {
  media: MediaKind;
  // A short sample clip of another video in the torrent. Only videos can be samples.
  sample: boolean;
  // Show, season and episode when a video's path names them (step 3.14),
  // otherwise null.
  episode: Episode | null;
}

export interface MediaSelection<F extends MediaFileInput> {
  // The input files in their original order, each with its classification.
  files: (F & FileMedia)[];
  // Index of the file to play by default, or null if there's no video.
  mainFile: number | null;
  // Indexes of all videos: main-sized ones, then the smaller ones such as
  // extras, then samples. Within each group, episodes come first in watching
  // order (step 3.14), then the rest in path order.
  videos: number[];
  // How many videos are main-sized (the first in `videos`), such as the
  // episodes of a season (step 4.6).
  mainVideos: number;
}

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  // A leading dot is a hidden file, not an extension.
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function mediaKind(name: string): MediaKind {
  const ext = extension(name);
  if (PLAYABLE_VIDEO.has(ext)) return 'video';
  if (OTHER_VIDEO.has(ext)) return 'video-may-not-play';
  if (SUBTITLES.has(ext)) return 'subtitle';
  return 'other';
}

function isVideo(media: MediaKind): boolean {
  return media === 'video' || media === 'video-may-not-play';
}

// Episodes before other videos, and in watching order among themselves, so a
// season plays in order even when its files are named differently.
function byEpisode(a: Episode | null, b: Episode | null): number {
  if (a && b) return compareEpisodes(a, b);
  return a ? -1 : b ? 1 : 0;
}

// Main file: among the main-sized videos, the first in path order that should
// play, or else the first that may not. So a film's .mp4 encode wins over its
// .mkv one, a season starts at its first episode, and a short .mp4 trailer never
// beats a full-length .mkv.
export function selectMedia<F extends MediaFileInput>(
  files: readonly F[],
): MediaSelection<F> {
  const classified = files.map((file) => ({
    ...file,
    media: mediaKind(file.name),
    sample: false,
    episode: isVideo(mediaKind(file.name)) ? parseEpisode(file.path) : null,
  }));
  const videos = classified.filter((file) => isVideo(file.media));
  // reduce rather than Math.max(...): a torrent can hold more files than a
  // call can take arguments.
  const largest = videos.reduce((max, file) => Math.max(max, file.length), 0);

  for (const video of videos) {
    video.sample =
      SAMPLE.test(video.path) && video.length < largest * SAMPLE_MAX_FRACTION;
  }

  // 0: main-sized, 1: smaller (extras), 2: sample. A sample is under
  // SAMPLE_MAX_FRACTION, so it is never main-sized.
  const group = (file: FileMedia & MediaFileInput): number =>
    file.sample ? 2 : file.length >= largest * MAIN_MIN_FRACTION ? 0 : 1;
  const ordered = videos.toSorted(
    (a, b) =>
      group(a) - group(b) ||
      byEpisode(a.episode, b.episode) ||
      pathOrder.compare(a.path, b.path) ||
      a.index - b.index,
  );
  const candidates = ordered.filter((file) => group(file) === 0);
  const main =
    candidates.find((file) => file.media === 'video') ?? candidates[0];

  return {
    files: classified,
    mainFile: main?.index ?? null,
    videos: ordered.map((file) => file.index),
    mainVideos: candidates.length,
  };
}

export interface SubtitleMatch {
  index: number;
  // Lower-case language code from the file name ("en", "pt-br"), or null.
  language: string | null;
}

// "en", "eng", "pt-BR" or "pt_BR" between the video's name and the extension.
const LANGUAGE = /^[a-z]{2,3}([-_][a-z0-9]{2,8})?$/i;

function withoutExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

// Decision #20: a subtitle belongs to a video when its name is the video's
// name, optionally followed by a language code: "Sintel.srt" and
// "Sintel.en.srt" both go with "Sintel.mp4". Folders are ignored, so
// "Subs/Sintel.en.srt" matches too. Returned in path order.
export function matchSubtitles<F extends MediaFileInput>(
  files: readonly F[],
  videoIndex: number,
): SubtitleMatch[] {
  const video = files.find((file) => file.index === videoIndex);
  if (!video) return [];
  const base = withoutExtension(video.name).toLowerCase();
  const matches: (SubtitleMatch & { path: string })[] = [];
  for (const file of files) {
    if (mediaKind(file.name) !== 'subtitle') continue;
    const stem = withoutExtension(file.name);
    if (stem.toLowerCase() === base) {
      matches.push({ index: file.index, language: null, path: file.path });
      continue;
    }
    const dot = stem.lastIndexOf('.');
    if (dot <= 0 || stem.slice(0, dot).toLowerCase() !== base) continue;
    const code = stem.slice(dot + 1);
    if (!LANGUAGE.test(code)) continue;
    matches.push({
      index: file.index,
      language: code.toLowerCase().replace('_', '-'),
      path: file.path,
    });
  }
  return matches
    .sort((a, b) => pathOrder.compare(a.path, b.path) || a.index - b.index)
    .map(({ index, language }) => ({ index, language }));
}

// Whether `next` reads as the part or episode after `current` when neither
// name is a recognised episode: its path, without the extension, has a number
// one higher at the first number that differs ("01 - Pilot" then
// "02 - Paper", "CD1/film" then "CD2/film"). Two copies of one film
// ("Film.mp4" and "Film.mkv", or "1080p" and "720p") don't.
function numberedAfter(current: string, next: string): boolean {
  const numbers = (path: string) =>
    (withoutExtension(path).match(/\d+/g) ?? []).map(Number);
  const a = numbers(current);
  const b = numbers(next);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return b[i] === a[i] + 1;
  }
  return false;
}

// Step 3.13: the video to download while `index` plays, so the next episode
// is on disk by the time it starts. It is the next main-sized video in the
// order `videos` lists them, which puts the main-sized ones first. null when
// `index` isn't a main-sized video (an extra or a sample) or is the last one.
// When both are episodes by name (step 3.14) the next one always counts; when
// only one is, it doesn't; when neither is, it must be numbered after it
// (numberedAfter()), so a film's second copy isn't fetched.
export function nextEpisode<F extends MediaFileInput>(
  files: readonly F[],
  index: number,
): number | null {
  const { files: classified, videos } = selectMedia(files);
  const byIndex = new Map(classified.map((file) => [file.index, file]));
  const largest = videos.reduce(
    (max, video) => Math.max(max, byIndex.get(video)?.length ?? 0),
    0,
  );
  const isMain = (video: number | undefined): boolean => {
    const file = video === undefined ? undefined : byIndex.get(video);
    return (
      file !== undefined &&
      !file.sample &&
      file.length >= largest * MAIN_MIN_FRACTION
    );
  };
  const position = videos.indexOf(index);
  if (position === -1 || !isMain(index)) return null;
  const next = videos[position + 1];
  if (!isMain(next)) return null;
  const current = byIndex.get(index);
  const candidate = byIndex.get(next);
  if (!current || !candidate) return null;
  if (current.episode && candidate.episode) return next;
  if (current.episode || candidate.episode) return null;
  return numberedAfter(current.path, candidate.path) ? next : null;
}
