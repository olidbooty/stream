// Step 4.2c: which videos a Roku probably can't play, so the owner knows
// before picking one on the TV. Roku Media Player has no VLC to fall back on
// and finds stream over DLNA (3.12). Its own "Supported files" screen lists:
//
//   video: H.264 or H.262 (MPEG-2) in MKV, MOV or MP4, and VP9 in MKV
//   audio: AAC, MP3, WAV (PCM), AIFF, FLAC, WMA, OGG
//
// Anything else, such as HEVC (x265), AV1, DTS or an .avi file, is marked.
// Two sources, both pure here: the file's name, which works before any of it
// is on disk, and ffprobe's streams once the file is complete (codec-probe.ts),
// which replaces the guess. Each issue is a short label such as "HEVC video",
// shown in the page and after the title in the Roku's DLNA list.

// The containers the Roku lists. .m4v is MP4 under another name.
const CONTAINERS = new Set(['mkv', 'mov', 'mp4', 'm4v']);

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function containerIssue(path: string): string | null {
  const ext = extension(path);
  if (CONTAINERS.has(ext)) return null;
  return ext ? `.${ext} file` : 'unknown file type';
}

// A tag in a release name, e.g. "x265" in "Film.2026.1080p.x265-GRP.mkv":
// not part of a longer word or number on either side.
const tag = (pattern: string) =>
  new RegExp(`(?<![a-z0-9])(?:${pattern})(?![a-z0-9])`, 'i');

const NAME_VIDEO: [RegExp, string][] = [
  [tag('hevc|[xh]\\.?265'), 'HEVC video'],
  [tag('av1'), 'AV1 video'],
  [tag('xvid|divx'), 'XviD video'],
];

// 10-bit H.264 (Hi10P) is a profile the Roku doesn't decode. 10-bit HEVC is
// already marked as HEVC.
const TEN_BIT = tag('10-?bit|hi10p?');

const NAME_AUDIO: [RegExp, string][] = [
  [tag('dts(?:-?(?:hd|ma|x|es))*'), 'DTS audio'],
  [tag('true-?hd'), 'TrueHD audio'],
  // DD5.1, DDP5.1, DD+, AC3, EAC3 and E-AC-3: Dolby Digital in some form.
  [
    new RegExp(
      `${tag('ddp|e-?ac-?3|ac-?3').source}|(?<![a-z0-9])dd(?:p|\\+)?(?=[257]\\.[01])|(?<![a-z0-9])dd\\+`,
      'i',
    ),
    'Dolby Digital audio',
  ],
];

// The guess from a file's path (folder names included, since a season pack
// often names its codec only on the folder). Empty when nothing in the name
// says the Roku can't play it.
export function rokuIssuesFromName(path: string): string[] {
  const issues: string[] = [];
  const container = containerIssue(path);
  if (container) issues.push(container);
  const video = NAME_VIDEO.find(([pattern]) => pattern.test(path));
  if (video) issues.push(video[1]);
  else if (TEN_BIT.test(path)) issues.push('10-bit H.264 video');
  const audio = NAME_AUDIO.find(([pattern]) => pattern.test(path));
  if (audio) issues.push(audio[1]);
  return issues;
}

// The parts of one stream in `ffprobe -show_streams -print_format json` this
// needs.
// Step 4.6 reads the same shape from a file's header (media-header.ts), and
// adds the size, channels and language the page shows.
export interface ProbedStream {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  channels?: number;
  tags?: { language?: string; title?: string };
  disposition?: { default?: number; attached_pic?: number; forced?: number };
}

const VIDEO_NAMES: Record<string, string> = {
  hevc: 'HEVC',
  av1: 'AV1',
  vp8: 'VP8',
  mpeg4: 'XviD',
  msmpeg4v3: 'DivX',
  vc1: 'VC-1',
  wmv3: 'WMV',
};

const AUDIO_NAMES: Record<string, string> = {
  dts: 'DTS',
  truehd: 'TrueHD',
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital',
  mp2: 'MP2',
};

// WMA, Ogg (Vorbis or Opus), FLAC, AAC, MP3 and PCM (WAV and AIFF hold it).
function audioPlays(codec: string): boolean {
  return (
    [
      'aac',
      'mp3',
      'flac',
      'vorbis',
      'opus',
      'wmav1',
      'wmav2',
      'wmapro',
    ].includes(codec) || codec.startsWith('pcm_')
  );
}

function videoIssue(stream: ProbedStream, container: string): string | null {
  const codec = stream.codec_name ?? '';
  if (codec === 'h264') {
    // Profiles beyond High ("High 10", "High 4:2:2", "High 4:4:4
    // Predictive") are rare outside anime and camera files, and the Roku
    // decodes none of them.
    const profile = stream.profile ?? '';
    if (/\b10\b/.test(profile)) return '10-bit H.264 video';
    if (/4:2:2|4:4:4/.test(profile)) return `H.264 ${profile} video`;
    return null;
  }
  if (codec === 'mpeg2video') return null;
  if (codec === 'vp9') return container === 'mkv' ? null : 'VP9 video';
  return `${VIDEO_NAMES[codec] ?? codec.toUpperCase()} video`;
}

// The answer from ffprobe's streams. The video is the first video stream
// that isn't cover art. The audio is the track the Roku starts with: the one
// marked default, or else the first.
export function rokuIssuesFromStreams(
  path: string,
  streams: readonly ProbedStream[],
): string[] {
  const issues: string[] = [];
  const container = containerIssue(path);
  if (container) issues.push(container);
  const video = streams.find(
    (stream) =>
      stream.codec_type === 'video' && !stream.disposition?.attached_pic,
  );
  const videoProblem = video ? videoIssue(video, extension(path)) : null;
  if (videoProblem) issues.push(videoProblem);
  const audios = streams.filter((stream) => stream.codec_type === 'audio');
  const audio =
    audios.find((stream) => stream.disposition?.default) ?? audios[0];
  const codec = audio?.codec_name ?? '';
  if (audio && !audioPlays(codec)) {
    issues.push(`${AUDIO_NAMES[codec] ?? codec.toUpperCase()} audio`);
  }
  return issues;
}

// Roku players name themselves in their User-Agent: "Roku/DVP-9.10
// (519.10E04111A)" from Roku OS, and "Roku/..." from Roku Media Player.
// Universal Media Server tells Rokus apart the same way.
export function isRoku(userAgent: string | undefined): boolean {
  return /(?<![a-z])roku(?![a-z])/i.test(userAgent ?? '');
}

// "Film (may not play: HEVC video, DTS audio)" for a DLNA title on a Roku.
export function withRokuIssues(
  title: string,
  issues: readonly string[],
): string {
  return issues.length === 0
    ? title
    : `${title} (may not play: ${issues.join(', ')})`;
}
