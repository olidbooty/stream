import { mediaKind } from './media.js';

// Step 4.6: problems a torrent's file list makes certain, known as soon as
// the metadata arrives and before anything downloads. Only what the names
// settle is here, because a warning that turns out wrong teaches people to
// skip the warnings: a program is a program whatever it is called, but a low
// bitrate or an odd group name proves nothing, so neither is checked.

export type FileWarningKind =
  | 'disguised'
  | 'codecInstaller'
  | 'program'
  | 'archivesOnly'
  | 'noVideo'
  | 'sampleOnly';

export interface FileWarning {
  kind: FileWarningKind;
  // 'warning' for a problem, shown in the warning colour; 'note' for a plain
  // fact, such as a music torrent having no video.
  level: 'warning' | 'note';
  // A few words for the closed tile, such as "Contains a program".
  short: string;
  // One sentence for the page, naming the files.
  message: string;
}

export interface WarningFileInput {
  path: string;
  length: number;
}

// Files Windows or macOS would run when opened. .js and .jar are left out:
// they turn up harmlessly in web and software torrents, and stream never
// runs anything.
const PROGRAMS = new Set([
  'exe',
  'scr',
  'com',
  'pif',
  'bat',
  'cmd',
  'msi',
  'lnk',
  'vbs',
  'vbe',
  'wsf',
  'ps1',
  'hta',
  'cpl',
  'apk',
  'dmg',
  'pkg',
  'app',
  'command',
]);

const ARCHIVES = new Set(['rar', 'zip', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']);
// Split RAR volumes: .r00, .r01, … and .001, .002, ….
const ARCHIVE_PART = /^(r\d{2}|\d{3})$/;

// Names scam torrents give the program they say is needed to play the video.
const INSTALLER_NAME = /codec|player|install|setup|download/i;

// "sample" or "samples" as a word, as server/media.ts matches it.
const SAMPLE = /(^|[^a-z0-9])samples?([^a-z0-9]|$)/i;

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

// The extension before the last one, as in "Film.mkv.exe".
function innerExtension(name: string): string {
  return extensionOf(name.slice(0, name.lastIndexOf('.')));
}

const isVideoName = (name: string) => {
  const kind = mediaKind(name);
  return kind === 'video' || kind === 'video-may-not-play';
};

// Up to three names, then how many more.
function list(names: readonly string[]): string {
  const shown = names.slice(0, 3).join(', ');
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown;
}

export function fileWarnings(
  files: readonly WarningFileInput[],
): FileWarning[] {
  const warnings: FileWarning[] = [];
  const names = files.map((file) => baseName(file.path));
  const programs = names.filter((name) => PROGRAMS.has(extensionOf(name)));
  const disguised = programs.filter((name) =>
    isVideoName(`x.${innerExtension(name)}`),
  );
  const hasVideo = names.some(isVideoName);
  // Only next to a video: a software torrent's setup.exe is what it is for.
  const installers = programs.filter(
    (name) =>
      hasVideo && !disguised.includes(name) && INSTALLER_NAME.test(name),
  );
  const others = programs.filter(
    (name) => !disguised.includes(name) && !installers.includes(name),
  );

  if (disguised.length > 0) {
    warnings.push({
      kind: 'disguised',
      level: 'warning',
      short: 'A program posing as a video',
      message: `A program named like a video: ${list(disguised)}. Don't open it.`,
    });
  }
  if (installers.length > 0) {
    warnings.push({
      kind: 'codecInstaller',
      level: 'warning',
      short: 'Asks you to install a program',
      message: `Asks you to install a program to play it (${list(installers)}). Videos never need one; it is likely malware.`,
    });
  }
  if (others.length > 0) {
    warnings.push({
      kind: 'program',
      level: 'warning',
      short: 'Contains a program',
      message: `Contains a program: ${list(others)}. stream never runs it, but don't open it on your computer.`,
    });
  }

  const videos = files.filter((file) => isVideoName(baseName(file.path)));
  const archives = names.filter((name) => {
    const ext = extensionOf(name);
    return ARCHIVES.has(ext) || ARCHIVE_PART.test(ext);
  });
  if (videos.length === 0 && archives.length > 0) {
    warnings.push({
      kind: 'archivesOnly',
      level: 'warning',
      short: 'Only archives, no video',
      message: `No video, only archives (${list(archives)}). stream can't play what's inside them.`,
    });
  } else if (videos.length === 0 && files.length > 0) {
    warnings.push({
      kind: 'noVideo',
      level: 'note',
      short: 'No video files',
      message: 'No video files in this torrent.',
    });
  } else if (
    videos.length > 0 &&
    videos.every((file) => SAMPLE.test(file.path))
  ) {
    warnings.push({
      kind: 'sampleOnly',
      level: 'warning',
      short: 'Only a sample',
      message: 'Only a sample: every video in it is named as a sample clip.',
    });
  }
  return warnings;
}
