import { createHash } from 'node:crypto';
import { createReadStream, type Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { type Request, type Response, Router } from 'express';
import { type CodecProbe, rokuIssuesOf } from './codec-probe.js';
import type { Episode } from './episodes.js';
import { streamFile } from './file-stream.js';
import {
  type MediaFileInput,
  type MediaKind,
  matchSubtitles,
  mediaKind,
  nextEpisode,
  selectMedia,
} from './media.js';
import { serveSubtitle } from './subtitles.js';

// Step 5.3: a folder of the user's own videos (MEDIA_DIR), listed and
// streamed next to the torrents: on the page, in /tv.m3u and over DLNA.
// Decision #42: it is only ever read. Nothing here opens a file for writing
// or deletes one, it is never inside DOWNLOAD_DIR (so the leftovers list and
// the disk limit never see it), and symbolic links are skipped, so nothing
// outside the folder is served.

// How long a scan is reused. A video copied into the folder shows up within
// this long, without watching the folder for changes.
export const RESCAN_MS = 30_000;

// A runaway folder (a whole disk mounted by mistake) stops being scanned here.
export const MAX_FILES = 20_000;

// Ids are the start of a SHA-1 of the file's path, so an address stays the
// same across rescans and restarts while the file stays put.
const ID = /^[0-9a-f]{16}$/;

export function fileId(path: string): string {
  return createHash('sha1').update(path).digest('hex').slice(0, 16);
}

// One video or subtitle file found in the folder.
export interface ScannedFile {
  id: string;
  name: string;
  // Relative to the folder, with `/` between folders.
  path: string;
  length: number;
}

export interface MediaSubtitle {
  id: string;
  // Lower-case language code from the file name, or null.
  language: string | null;
}

// What GET /api/media lists per video.
export interface MediaVideo extends ScannedFile {
  media: Extract<MediaKind, 'video' | 'video-may-not-play'>;
  // A short sample clip of a bigger video in the same folder; left off the
  // TV lists, like a torrent's.
  sample: boolean;
  episode: Episode | null;
  // What a TV calls it: "Show S01E02 - Title", or the name without the
  // extension.
  title: string;
  subtitles: MediaSubtitle[];
  // Step 4.2c: why a Roku probably can't play it.
  roku: string[];
  // Step 3.15: the id of the episode the player offers when this one ends,
  // found the way a torrent's is (nextEpisode()); null when there is none.
  next: string | null;
}

export interface MediaFolderInfo {
  // False when MEDIA_DIR isn't set.
  on: boolean;
  videos: MediaVideo[];
}

const pathOrder = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});

function withoutExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

// Videos and subtitles under `dir`, hidden files and folders and symbolic
// links left out. Folders that can't be read are skipped.
export async function scanFolder(
  dir: string,
  maxFiles = MAX_FILES,
): Promise<ScannedFile[]> {
  const found: ScannedFile[] = [];
  const walk = async (folder: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxFiles) return;
      if (entry.name.startsWith('.')) continue;
      const absolute = join(folder, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
      } else if (entry.isFile() && mediaKind(entry.name) !== 'other') {
        try {
          const { size } = await stat(absolute);
          const path = relative(dir, absolute).split(sep).join('/');
          found.push({
            id: fileId(path),
            name: entry.name,
            path,
            length: size,
          });
        } catch {
          // Gone since readdir.
        }
      }
    }
  };
  await walk(dir);
  return found;
}

function nextId(
  inputs: readonly (MediaFileInput & ScannedFile)[],
  index: number,
): string | null {
  const next = nextEpisode(inputs, index);
  return next === null ? null : inputs[next].id;
}

// Each top-level folder is treated like one torrent (a film with its
// subtitles, or a show's seasons), and the loose files at the top as one
// more: selectMedia() orders its videos and spots samples, and subtitles
// match within it. Folders are listed in name order, loose files first.
// The Roku marks are left empty: MediaFolder adds them.
export function listVideos(files: readonly ScannedFile[]): MediaVideo[] {
  const groups = new Map<string, ScannedFile[]>();
  for (const file of files) {
    const slash = file.path.indexOf('/');
    const key = slash === -1 ? '' : file.path.slice(0, slash);
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const keys = [...groups.keys()].sort((a, b) => pathOrder.compare(a, b));
  return keys.flatMap((key) => {
    const inputs: (MediaFileInput & ScannedFile)[] = (
      groups.get(key) ?? []
    ).map((file, index) => ({ ...file, index }));
    const { files: classified, videos } = selectMedia(inputs);
    return videos.map((index) => {
      const file = classified[index];
      const { id, name, path, length, sample, episode } = file;
      return {
        id,
        name,
        path,
        length,
        media: file.media as MediaVideo['media'],
        sample,
        episode,
        title: episode?.title ?? withoutExtension(name),
        subtitles: matchSubtitles(inputs, index).map((match) => ({
          id: inputs[match.index].id,
          language: match.language,
        })),
        roku: [],
        next: nextId(inputs, index),
      };
    });
  });
}

export interface MediaListing {
  videos: MediaVideo[];
  // Every scanned file by id, subtitles included.
  files: Map<string, ScannedFile>;
}

// The folder's contents, scanned when asked and reused for RESCAN_MS.
export class MediaFolder {
  readonly dir: string;
  private readonly probe?: CodecProbe;
  private readonly now: () => number;
  private readonly rescanMs: number;
  private last?: { at: number; listing: MediaListing };
  private pending?: Promise<MediaListing>;

  constructor(
    dir: string,
    {
      probe,
      now = Date.now,
      rescanMs = RESCAN_MS,
    }: { probe?: CodecProbe; now?: () => number; rescanMs?: number } = {},
  ) {
    this.dir = resolve(dir);
    this.probe = probe;
    this.now = now;
    this.rescanMs = rescanMs;
  }

  absolute(file: ScannedFile): string {
    return join(this.dir, ...file.path.split('/'));
  }

  async list(): Promise<MediaListing> {
    if (this.last && this.now() - this.last.at < this.rescanMs) {
      // The Roku marks fill in as ffprobe finishes, so they are read again.
      return this.withMarks(this.last.listing);
    }
    this.pending ??= scanFolder(this.dir)
      .then((files) => {
        const listing = {
          videos: listVideos(files),
          files: new Map(files.map((file) => [file.id, file])),
        };
        this.last = { at: this.now(), listing };
        return listing;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.withMarks(await this.pending);
  }

  private withMarks(listing: MediaListing): MediaListing {
    return {
      ...listing,
      videos: listing.videos.map((video) => ({
        ...video,
        roku: rokuIssuesOf(
          `media/${video.id}`,
          video.path,
          this.absolute(video),
          this.probe,
        ),
      })),
    };
  }
}

// A file of the folder as file-stream.ts and subtitles.ts read one. The size
// is read again, in case the file changed since the scan.
async function openFile(
  folder: MediaFolder,
  id: string,
): Promise<
  | {
      name: string;
      type: string;
      length: number;
      createReadStream(range?: {
        start: number;
        end: number;
      }): ReturnType<typeof createReadStream>;
    }
  | undefined
> {
  if (!ID.test(id)) return undefined;
  const file = (await folder.list()).files.get(id);
  if (!file) return undefined;
  const path = folder.absolute(file);
  try {
    const stats = await stat(path);
    if (!stats.isFile()) return undefined;
    return {
      name: file.name,
      type: videoType(file.name),
      length: stats.size,
      createReadStream: (range) => createReadStream(path, range),
    };
  } catch {
    return undefined;
  }
}

// Types a <video> and VLC know a container by. Others get video/x-<ext>,
// which still plays: browsers go by the bytes.
const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  ogv: 'video/ogg',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  mts: 'video/mp2t',
};

export function videoType(name: string): string {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (mediaKind(name) === 'subtitle') return 'text/plain';
  return (
    VIDEO_TYPES[extension] ??
    `video/x-${extension.replace(/[^a-z0-9]/g, '') || 'unknown'}`
  );
}

export function mediaStreamPath(id: string): string {
  return `/api/media/files/${id}/stream`;
}

export function mediaSubtitlesPath(id: string): string {
  return `/api/media/files/${id}/subtitles.vtt`;
}

const notFound = (res: Response) =>
  res.status(404).json({ error: 'No such file in the media folder' });

// GET /api/media lists the videos; their files stream like a torrent's.
// Without a folder the list answers { on: false } and the files 404.
export function mediaRouter(folder: MediaFolder | undefined): Router {
  const router = Router();

  router.get('/api/media', async (_req, res) => {
    res.json({
      on: folder !== undefined,
      videos: folder ? (await folder.list()).videos : [],
    } satisfies MediaFolderInfo);
  });

  // The file :id names, or undefined once the 404 is sent.
  const file = async (req: Request, res: Response) => {
    const found = folder && (await openFile(folder, String(req.params.id)));
    if (!found) notFound(res);
    return found || undefined;
  };

  // Like a torrent's stream route: Range requests answer 206.
  router.get('/api/media/files/:id/stream', async (req, res) => {
    const found = await file(req, res);
    if (found) streamFile(req, res, found);
  });

  router.get('/api/media/files/:id/subtitles.vtt', async (req, res) => {
    const found = await file(req, res);
    if (!found) return;
    if (mediaKind(found.name) !== 'subtitle') {
      res.status(400).json({ error: 'Only a .srt or .vtt file has subtitles' });
      return;
    }
    serveSubtitle(res, found);
  });

  return router;
}

// Whether one folder is inside the other, or the same. The media folder may
// not overlap DOWNLOAD_DIR: Settings could then offer its files as leftovers
// to delete.
export function overlaps(a: string, b: string): boolean {
  const inside = (child: string, parent: string) => {
    const path = relative(parent, child);
    return (
      path === '' ||
      (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path))
    );
  };
  return inside(resolve(a), resolve(b)) || inside(resolve(b), resolve(a));
}

// MEDIA_DIR, checked at startup: undefined (with the reason logged) when it
// isn't set, isn't a folder, or overlaps DOWNLOAD_DIR.
export async function mediaDirFrom(
  value: string | undefined,
  downloadDir: string,
  log: (message: string) => void = console.warn,
): Promise<string | undefined> {
  if (!value) return undefined;
  const dir = resolve(value);
  try {
    if (!(await stat(dir)).isDirectory()) throw new Error('not a folder');
  } catch {
    log(
      `media folder off: MEDIA_DIR=${value} isn't a folder this server can read`,
    );
    return undefined;
  }
  if (overlaps(dir, downloadDir)) {
    log(
      `media folder off: MEDIA_DIR=${value} overlaps DOWNLOAD_DIR, so its files could be offered for deleting. Use a separate folder`,
    );
    return undefined;
  }
  return dir;
}
