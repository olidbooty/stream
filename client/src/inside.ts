import type { TrackFacts, VideoFacts } from '../../server/torrent-inspect.js';
import type { TorrentInspection } from '../../server/torrents-api.js';

// Step 4.6: the words for what a torrent holds. Pure, so the page and the
// gallery show the same text and tests need no DOM.

const CODECS: Record<string, string> = {
  h264: 'H.264',
  hevc: 'HEVC',
  av1: 'AV1',
  vp9: 'VP9',
  vp8: 'VP8',
  mpeg4: 'XviD',
  msmpeg4v3: 'DivX',
  mpeg2video: 'MPEG-2',
  mpeg1video: 'MPEG-1',
  theora: 'Theora',
  vc1: 'VC-1',
  wmv3: 'WMV',
  prores: 'ProRes',
  aac: 'AAC',
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital Plus',
  dts: 'DTS',
  truehd: 'TrueHD',
  flac: 'FLAC',
  opus: 'Opus',
  vorbis: 'Vorbis',
  mp3: 'MP3',
  mp2: 'MP2',
  alac: 'ALAC',
  wmav2: 'WMA',
  wmapro: 'WMA Pro',
  subrip: 'SRT',
  ass: 'ASS',
  webvtt: 'WebVTT',
  mov_text: 'text',
  hdmv_pgs_subtitle: 'PGS',
  dvd_subtitle: 'VobSub',
  dvb_subtitle: 'DVB',
};

export function codecLabel(codec: string, profile: string | null = null) {
  if (codec.startsWith('pcm_')) return 'PCM';
  const name = CODECS[codec] ?? codec.toUpperCase();
  // The 10-bit variants matter to TVs, so they are named.
  if (profile && /\b10\b/.test(profile)) return `${name} 10-bit`;
  return name;
}

const languages = new Intl.DisplayNames(['en'], { type: 'language' });

// "eng" or "en-GB" as "English" or "British English"; the code itself if it
// isn't one.
export function languageLabel(code: string): string {
  try {
    const name = languages.of(code);
    return name && name !== code ? name : code;
  } catch {
    return code;
  }
}

// By width, since films are often letterboxed: 1920×800 is still 1080p.
export function resolutionLabel(width: number | null, height: number | null) {
  if (!width || !height) return null;
  if (width >= 3200 || height >= 1800) return '4K';
  if (width >= 1800 || height >= 1000) return '1080p';
  if (width >= 1200 || height >= 700) return '720p';
  return `${height}p`;
}

export function durationLabel(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function channelsLabel(channels: number | null): string | null {
  if (channels === 1) return 'mono';
  if (channels === 2) return 'stereo';
  if (channels === 6) return '5.1';
  if (channels === 8) return '7.1';
  return channels ? `${channels} channels` : null;
}

function audioLabel(track: TrackFacts): string {
  const sound = [codecLabel(track.codec), channelsLabel(track.channels)]
    .filter(Boolean)
    .join(' ');
  return track.language ? `${languageLabel(track.language)} (${sound})` : sound;
}

// Each language once, in file order; untagged tracks counted at the end.
function subtitleLabels(tracks: readonly TrackFacts[]): string[] {
  const labels: string[] = [];
  let untagged = 0;
  for (const track of tracks) {
    if (!track.language) {
      untagged++;
      continue;
    }
    const label = `${languageLabel(track.language)}${track.forced ? ' (forced)' : ''}`;
    if (!labels.includes(label)) labels.push(label);
  }
  if (untagged > 0) {
    labels.push(
      labels.length > 0
        ? `${untagged} more`
        : `${untagged} ${untagged === 1 ? 'track' : 'tracks'} with no language`,
    );
  }
  return labels;
}

export interface InsideText {
  // Certain problems, shown in the warning colour.
  warnings: string[];
  // Plain facts and notes, one line each.
  lines: string[];
}

function videoLines(facts: VideoFacts, mainVideos: number): string[] {
  const lead = mainVideos > 1 ? `First of ${mainVideos} videos: ` : '';
  switch (facts.check) {
    case 'checking':
      return [`${lead}Checking what's in the video…`];
    case 'unknown':
      return [`${lead}Couldn't check the video yet.`];
    case 'unsupported':
      return [];
  }
  const video = facts.tracks.find((track) => track.type === 'video');
  const audio = facts.tracks.filter((track) => track.type === 'audio');
  const subtitles = facts.tracks.filter((track) => track.type === 'subtitle');
  const picture = [
    video ? resolutionLabel(video.width, video.height) : null,
    video ? codecLabel(video.codec, video.profile) : 'No picture track',
    facts.duration ? durationLabel(facts.duration) : null,
  ].filter(Boolean);
  const lines = [`${lead}${picture.join(' · ')}`];
  if (audio.length > 0) {
    lines.push(`Audio: ${audio.map(audioLabel).join(', ')}`);
  } else {
    lines.push('No sound track');
  }
  if (subtitles.length > 0) {
    lines.push(
      `Subtitles in the file: ${subtitleLabels(subtitles).join(', ')}. They show in VLC, not in the browser.`,
    );
  }
  return lines;
}

export function insideText(inspection: TorrentInspection): InsideText {
  const warnings = inspection.warnings
    .filter((warning) => warning.level === 'warning')
    .map((warning) => warning.message);
  const notes = inspection.warnings
    .filter((warning) => warning.level === 'note')
    .map((warning) => warning.message);
  return {
    warnings,
    lines: [
      ...notes,
      ...(inspection.video
        ? videoLines(inspection.video, inspection.mainVideos)
        : []),
    ],
  };
}
