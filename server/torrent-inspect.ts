import { join } from 'node:path';
import type { Torrent, TorrentFile } from 'webtorrent';
import type { CodecProbe } from './codec-probe.js';
import { type ByteReader, readMediaHeader } from './media-header.js';
import type { ProbedStream } from './roku.js';

// Step 4.6: reads the main video's header as soon as a torrent has its file
// list, so the page shows its picture size, codecs, running time and
// languages within seconds. Reading a range makes WebTorrent fetch those
// pieces first, as playing does, so the cost is the first piece (and, for an
// MP4 with its index at the end, one or two near the end).
//
// Lookups are cheap and start the read in the background, as CodecProbe's
// do: the list asks every second. What the header says is handed to the
// CodecProbe too, so the Roku marks use it until ffprobe has read the whole
// file.

// How long a read may take before the page says "Couldn't check yet". A
// healthy swarm delivers one piece in a few seconds.
export const INSPECT_TIMEOUT_MS = 60_000;

// After a read gave up, when to try again while the file is still incomplete.
// A complete file is tried again at once, since it reads from disk.
export const INSPECT_RETRY_MS = 10 * 60_000;

// The containers media-header.ts reads.
const HEADER_EXTENSIONS = new Set(['mkv', 'webm', 'mk3d', 'mp4', 'm4v', 'mov']);

export type VideoCheck =
  // Reading the header now.
  | 'checking'
  | 'done'
  // Couldn't read it yet: the torrent is paused and the header's pieces
  // aren't on disk, or no peer sent them in time. Never a warning: it says nothing about the file.
  | 'unknown'
  // A container this doesn't read yet, such as AVI; ffprobe fills it in once
  // the file is complete, when it is installed.
  | 'unsupported';

// One track, in a shape the page needs: ffprobe's names for codecs and ISO
// 639-2 codes (or BCP 47 tags) for languages.
export interface TrackFacts {
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  profile: string | null;
  width: number | null;
  height: number | null;
  channels: number | null;
  // null when the file doesn't say ("und").
  language: string | null;
  title: string | null;
  default: boolean;
  forced: boolean;
}

export interface VideoFacts {
  // The file these are about: the torrent's main video.
  index: number;
  check: VideoCheck;
  // Seconds; null when not known.
  duration: number | null;
  // Empty until check is 'done'.
  tracks: TrackFacts[];
}

export function trackFacts(streams: readonly ProbedStream[]): TrackFacts[] {
  const tracks: TrackFacts[] = [];
  for (const stream of streams) {
    const type = stream.codec_type;
    if (type !== 'video' && type !== 'audio' && type !== 'subtitle') continue;
    // Cover art is a picture, not the film.
    if (stream.disposition?.attached_pic) continue;
    const language = stream.tags?.language?.trim() || null;
    tracks.push({
      type,
      codec: stream.codec_name ?? 'unknown',
      profile: stream.profile ?? null,
      width: stream.width || null,
      height: stream.height || null,
      channels: stream.channels || null,
      language: language && language !== 'und' ? language : null,
      title: stream.tags?.title?.trim() || null,
      default: Boolean(stream.disposition?.default),
      forced: Boolean(stream.disposition?.forced),
    });
  }
  return tracks;
}

type Entry =
  | { state: 'checking' }
  | { state: 'done'; duration: number | null; streams: ProbedStream[] }
  | { state: 'unsupported' }
  // `whileIncomplete`: the file wasn't complete then, so it is worth reading
  // again from disk once it is. `whilePaused`: only what was on disk could be
  // read, so it is worth trying again once the torrent runs.
  | {
      state: 'failed';
      at: number;
      whileIncomplete: boolean;
      whilePaused: boolean;
    };

// Whether bytes `start` to `end` (inclusive) of `file` are verified on disk.
// webtorrent@3 keeps the verified pieces in torrent.bitfield, which its
// types leave out (as server/file-pieces.ts reads it).
export function onDisk(
  torrent: Pick<Torrent, 'pieceLength'>,
  file: Pick<TorrentFile, 'done' | 'offset'>,
  start: number,
  end: number,
): boolean {
  if (file.done) return true;
  const { pieceLength } = torrent;
  const { bitfield } = torrent as {
    bitfield?: { get(index: number): boolean } | null;
  };
  if (!bitfield || !pieceLength) return false;
  const first = Math.floor((file.offset + start) / pieceLength);
  const last = Math.floor((file.offset + end) / pieceLength);
  for (let piece = first; piece <= last; piece++) {
    if (!bitfield.get(piece)) return false;
  }
  return true;
}

export class NotOnDisk extends Error {}

// Reads a byte range of a torrent's file. Every stream it opens is closed
// when `signal` aborts, so a read that gave up stops asking for pieces.
// With `available`, a range it says isn't on disk is refused (NotOnDisk)
// rather than read, so nothing is fetched: for a paused torrent.
export function torrentFileReader(
  file: Pick<TorrentFile, 'length' | 'createReadStream'>,
  signal: AbortSignal,
  available?: (start: number, end: number) => boolean,
): ByteReader {
  return (start, length) =>
    new Promise((resolve, reject) => {
      const end = Math.min(start + length, file.length) - 1;
      if (end < start) return resolve(new Uint8Array(0));
      if (available && !available(start, end)) {
        return reject(new NotOnDisk('Not on disk'));
      }
      const wanted = end - start + 1;
      // Both WebTorrent and the fake read to the end of the file when `end`
      // is 0, so a one-byte read at the start is cut here instead.
      const stream = file.createReadStream({ start, end: Math.max(end, 1) });
      const chunks: Uint8Array[] = [];
      let got = 0;
      const finish = (error?: Error) => {
        signal.removeEventListener('abort', abort);
        stream.destroy();
        if (error) reject(error);
        else resolve(Buffer.concat(chunks).subarray(0, wanted));
      };
      const abort = () => finish(new Error('Gave up reading the header'));
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort);
      stream.on('data', (chunk: Uint8Array) => {
        chunks.push(chunk);
        got += chunk.length;
        if (got >= wanted) finish();
      });
      stream.on('end', () => finish());
      stream.on('error', (err: Error) => finish(err));
    });
}

export interface InspectorOptions {
  probe?: CodecProbe;
  timeoutMs?: number;
  retryMs?: number;
  now?: () => number;
}

export class Inspector {
  private readonly entries = new Map<string, Entry>();
  private readonly running = new Set<Promise<void>>();
  private readonly probe?: CodecProbe;
  private readonly timeoutMs: number;
  private readonly retryMs: number;
  private readonly now: () => number;

  constructor({
    probe,
    timeoutMs = INSPECT_TIMEOUT_MS,
    retryMs = INSPECT_RETRY_MS,
    now = Date.now,
  }: InspectorOptions = {}) {
    this.probe = probe;
    this.timeoutMs = timeoutMs;
    this.retryMs = retryMs;
    this.now = now;
  }

  // What is known about video `index` of `torrent`, starting a read when
  // nothing is yet.
  facts(torrent: Torrent, index: number): VideoFacts {
    const file = torrent.files[index];
    const key = `${torrent.infoHash}/${index}`;
    const path =
      file.done && torrent.path ? join(torrent.path, file.path) : null;
    const dot = file.name.lastIndexOf('.');
    const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';

    if (!HEADER_EXTENSIONS.has(extension)) {
      return this.fromProbe(index, key, path);
    }
    let entry = this.entries.get(key);
    if (
      entry?.state === 'failed' &&
      ((entry.whileIncomplete && file.done) ||
        (entry.whilePaused && !torrent.paused) ||
        this.now() - entry.at >= this.retryMs)
    ) {
      entry = undefined;
    }
    if (!entry) {
      // Checking existing data: WebTorrent can't read yet, and will in a
      // moment.
      if (!torrent.ready) return this.unread(index, 'checking');
      entry = { state: 'checking' };
      this.entries.set(key, entry);
      // Paused: no piece would arrive, so only what is on disk is read.
      this.start(key, file, torrent.paused ? torrent : undefined);
    }
    switch (entry.state) {
      case 'done':
        return {
          index,
          check: 'done',
          duration: entry.duration,
          tracks: trackFacts(entry.streams),
        };
      case 'unsupported':
        return this.fromProbe(index, key, path);
      case 'failed':
        return this.unread(index, 'unknown');
      default:
        return this.unread(index, 'checking');
    }
  }

  // Forgets a removed torrent, so adding it again reads it again.
  forget(infoHash: string): void {
    for (const key of this.entries.keys()) {
      if (key.startsWith(`${infoHash}/`)) this.entries.delete(key);
    }
  }

  // Resolves once no read is running; for tests.
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running);
  }

  private unread(index: number, check: VideoCheck): VideoFacts {
    return { index, check, duration: null, tracks: [] };
  }

  // For a container the header reader doesn't know: ffprobe's streams once
  // the file is complete, if it is installed.
  private fromProbe(
    index: number,
    key: string,
    path: string | null,
  ): VideoFacts {
    const streams = this.probe?.probed(key, path);
    return streams
      ? { index, check: 'done', duration: null, tracks: trackFacts(streams) }
      : this.unread(index, 'unsupported');
  }

  // With `paused`, reads only pieces already on disk.
  private start(key: string, file: TorrentFile, paused?: Torrent): void {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    const wasDone = file.done;
    const job = (async () => {
      try {
        const header = await readMediaHeader(
          torrentFileReader(
            file,
            controller.signal,
            paused && ((start, end) => onDisk(paused, file, start, end)),
          ),
          file.length,
        );
        if (!header) {
          this.settle(key, { state: 'unsupported' });
          return;
        }
        if (
          this.settle(key, {
            state: 'done',
            duration: header.duration,
            streams: header.streams,
          })
        ) {
          this.probe?.remember(key, header.streams);
        }
      } catch {
        this.settle(key, {
          state: 'failed',
          at: this.now(),
          whileIncomplete: !wasDone,
          whilePaused: paused !== undefined,
        });
      } finally {
        clearTimeout(timer);
      }
    })();
    this.running.add(job);
    void job.finally(() => this.running.delete(job));
  }

  // Only if the torrent wasn't removed while reading.
  private settle(key: string, entry: Entry): boolean {
    if (!this.entries.has(key)) return false;
    this.entries.set(key, entry);
    return true;
  }
}
