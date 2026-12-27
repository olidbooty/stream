import { type ChildProcess, spawn } from 'node:child_process';
import type { RequestHandler } from 'express';

// Keeps the computer from going to sleep while someone is watching, so a
// video on a TV or phone doesn't stop halfway. Only macOS for now: it runs
// the built-in `caffeinate -i`, which stops idle sleep but lets the display
// sleep, and `-w <pid>` ends it when the server exits, even on a crash or
// `kill -9`. Elsewhere (Linux, Docker) it does nothing.
//
// "Watching" means a stream request is open and sending bytes. A paused or
// stalled player keeps its connection but stops reading, so once no bytes
// have gone out for the grace period the computer may sleep as usual. Players
// also read in bursts, buffering ahead and then pausing for a while, which
// the grace period covers.

export const GRACE_MS = 10 * 60 * 1000;
// How often open streams are checked for bytes sent.
export const CHECK_MS = 30 * 1000;

// What stops sleep while it is held; release() lets the computer sleep again.
export interface SleepBlock {
  release(): void;
}
// Returns undefined when sleep can't be blocked.
export type BlockSleep = () => SleepBlock | undefined;

export interface KeepAwakeOptions {
  block: BlockSleep;
  graceMs?: number;
  checkMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

// KEEP_AWAKE=1 (npm run start:keep-alive) turns it on; off by default, and
// only ever on macOS.
export function keepAwakeEnabled(
  value: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (value !== undefined && value !== '' && value !== '1' && value !== '0') {
    throw new Error(`KEEP_AWAKE must be 1 or 0, got "${value}"`);
  }
  return value === '1' && platform === 'darwin';
}

export class KeepAwake {
  readonly #block: BlockSleep;
  readonly #graceMs: number;
  readonly #checkMs: number;
  readonly #now: () => number;
  readonly #log: (message: string) => void;
  // Each open stream and the bytes it had sent at the last check.
  readonly #streams = new Map<() => number, number>();
  #lastActivity = Number.NEGATIVE_INFINITY;
  #held: SleepBlock | undefined;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor({
    block,
    graceMs = GRACE_MS,
    checkMs = CHECK_MS,
    now = Date.now,
    log = console.log,
  }: KeepAwakeOptions) {
    this.#block = block;
    this.#graceMs = graceMs;
    this.#checkMs = checkMs;
    this.#now = now;
    this.#log = log;
  }

  get awake(): boolean {
    return this.#held !== undefined;
  }

  get watching(): number {
    return this.#streams.size;
  }

  // A stream has started. bytesSent() is read at each check, so a player that
  // stops reading stops counting. Call the returned function when it ends.
  watch(bytesSent: () => number): () => void {
    this.#streams.set(bytesSent, bytesSent());
    this.#activity();
    return () => {
      if (!this.#streams.delete(bytesSent)) return;
      this.#activity();
    };
  }

  // Lets the computer sleep at once, for good. Called on shutdown.
  stop(): void {
    this.#stopped = true;
    this.#streams.clear();
    this.#release();
  }

  #activity(): void {
    this.#lastActivity = this.#now();
    if (this.#held || this.#stopped) return;
    this.#held = this.#block();
    if (!this.#held) return;
    this.#log(
      'someone is watching: keeping the computer awake (the display may still sleep)',
    );
    this.#timer = setInterval(() => this.#check(), this.#checkMs);
    // Never what keeps the server running.
    this.#timer.unref();
  }

  #check(): void {
    for (const [bytesSent, before] of this.#streams) {
      const sent = bytesSent();
      if (sent !== before) {
        this.#streams.set(bytesSent, sent);
        this.#lastActivity = this.#now();
      }
    }
    if (this.#now() - this.#lastActivity >= this.#graceMs) {
      this.#release();
      this.#log(
        `nothing streamed for ${Math.round(this.#graceMs / 60000)} minutes: the computer may sleep again`,
      );
    }
  }

  #release(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#held?.release();
    this.#held = undefined;
  }
}

// The stream routes: a torrent's file and a media folder file. The page,
// /tv.m3u and DLNA all play from these.
const STREAM_PATH =
  /^\/api\/(?:torrents\/[^/]+\/files\/[^/]+|media\/files\/[^/]+)\/stream$/;

// Counts every GET of a stream route as watching until its response closes.
export function keepAwakeMiddleware(keepAwake: KeepAwake): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' && STREAM_PATH.test(req.path)) {
      const socket = req.socket;
      const start = socket.bytesWritten;
      // Per request, since a kept-alive socket carries several.
      const done = keepAwake.watch(() => socket.bytesWritten - start);
      res.once('close', done);
    }
    next();
  };
}

type Spawn = (
  command: string,
  args: readonly string[],
  options: { stdio: 'ignore' },
) => ChildProcess;

// macOS: holds `caffeinate -i -w <pid>` while sleep is blocked. If it can't
// run, says so once and doesn't try again.
export function caffeinate({
  pid = process.pid,
  run = spawn as Spawn,
  warn = console.warn,
}: {
  pid?: number;
  run?: Spawn;
  warn?: (message: string) => void;
} = {}): BlockSleep {
  let broken = false;
  return () => {
    if (broken) return undefined;
    let child: ChildProcess;
    try {
      child = run('caffeinate', ['-i', '-w', String(pid)], {
        stdio: 'ignore',
      });
    } catch (err) {
      broken = true;
      warn(`can't keep the computer awake: ${(err as Error).message}`);
      return undefined;
    }
    child.on('error', (err) => {
      if (broken) return;
      broken = true;
      warn(`can't keep the computer awake: ${err.message}`);
    });
    child.unref();
    return { release: () => child.kill() };
  };
}
