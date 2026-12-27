import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { Torrent } from 'webtorrent';
import {
  type ProbedStream,
  rokuIssuesFromName,
  rokuIssuesFromStreams,
} from './roku.js';

// Step 4.2c: reads a complete video's real codecs with ffprobe, so the Roku
// marks (server/roku.ts) stop being a guess from the name. ffprobe stays
// optional (Decision #17): without it every lookup answers undefined and the
// name decides. Only files fully on disk are probed, straight from the file,
// so probing never downloads anything. One probe runs at a time and each
// answer is kept for as long as the server runs: a torrent's content never
// changes under its info hash.

// The longest one probe may take; a healthy one is well under a second.
const PROBE_TIMEOUT_MS = 30_000;

export type RunFfprobe = (path: string) => Promise<ProbedStream[]>;

export class FfprobeMissing extends Error {}

export const runFfprobe: RunFfprobe = (path) =>
  new Promise((resolve, reject) => {
    execFile(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_entries',
        'stream=codec_type,codec_name,profile,width,height,channels:stream_tags=language,title:stream_disposition=default,attached_pic,forced',
        // The path comes from a torrent, so it must never read as an option.
        `file:${path}`,
      ],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(
            (err as NodeJS.ErrnoException).code === 'ENOENT'
              ? new FfprobeMissing('ffprobe is not installed')
              : err,
          );
          return;
        }
        try {
          const { streams } = JSON.parse(stdout) as {
            streams?: ProbedStream[];
          };
          resolve(streams ?? []);
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  });

export interface CodecProbeOptions {
  run?: RunFfprobe;
  // Told once if ffprobe isn't installed.
  log?: (message: string) => void;
}

export class CodecProbe {
  // null: probed and failed, so the name decides.
  private readonly results = new Map<string, ProbedStream[] | null>();
  // Step 4.6: streams read from a file's header (media-header.ts) before the
  // file is complete. ffprobe's answer, once there is one, wins.
  private readonly headers = new Map<string, ProbedStream[]>();
  private readonly queue: { key: string; path: string }[] = [];
  private readonly queued = new Set<string>();
  private running = false;
  private missing = false;
  private readonly run: RunFfprobe;
  private readonly log: (message: string) => void;
  // Resolves once the queue is empty; for tests.
  private idleWaiters: (() => void)[] = [];

  constructor({ run = runFfprobe, log = console.log }: CodecProbeOptions = {}) {
    this.run = run;
    this.log = log;
  }

  // The streams of `key` if they are known. With a path (the file is complete),
  // an unknown file is probed in the background, so a later lookup has them.
  lookup(key: string, path: string | null): ProbedStream[] | undefined {
    const result = this.probed(key, path);
    return result ?? this.headers.get(key);
  }

  // ffprobe's answer alone, leaving out what a header said.
  probed(key: string, path: string | null): ProbedStream[] | undefined {
    const result = this.results.get(key);
    if (result !== undefined) return result ?? undefined;
    if (path && !this.missing && !this.queued.has(key)) {
      this.queued.add(key);
      this.queue.push({ key, path });
      void this.drain();
    }
    return undefined;
  }

  // What a file's header says, for lookups until ffprobe has read the file.
  remember(key: string, streams: ProbedStream[]): void {
    this.headers.set(key, streams);
  }

  idle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    for (let job = this.queue.shift(); job; job = this.queue.shift()) {
      try {
        this.results.set(job.key, await this.run(job.path));
      } catch (err) {
        if (err instanceof FfprobeMissing) {
          this.missing = true;
          this.queue.length = 0;
          this.log('ffprobe not found: Roku marks come from file names only');
        } else {
          this.results.set(job.key, null);
        }
      } finally {
        this.queued.delete(job.key);
      }
    }
    this.running = false;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}

// A video's Roku issues: from ffprobe once the file is complete and probed,
// from its name until then.
export function rokuIssues(
  torrent: Torrent,
  index: number,
  probe: CodecProbe | undefined,
): string[] {
  const file = torrent.files[index];
  const path = file.done && torrent.path ? join(torrent.path, file.path) : null;
  return rokuIssuesOf(`${torrent.infoHash}/${index}`, file.path, path, probe);
}

// The same for any video: `key` names it to the probe, `name` is its path for
// the name checks and `path` where ffprobe reads it, or null while it is
// incomplete. Step 5.3 uses it for the media folder.
export function rokuIssuesOf(
  key: string,
  name: string,
  path: string | null,
  probe: CodecProbe | undefined,
): string[] {
  const streams = probe?.lookup(key, path);
  return streams
    ? rokuIssuesFromStreams(name, streams)
    : rokuIssuesFromName(name);
}
