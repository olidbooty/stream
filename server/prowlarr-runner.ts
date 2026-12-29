import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { writeFileAtomically } from './atomic-file.js';
import { Prowlarr } from './prowlarr.js';
import {
  BINARY_PATH,
  DownloadInterrupted,
  type DownloadProgress,
  downloadRelease,
  InstallError,
  isNewer,
  latestRelease,
  prowlarrBuild,
  RELEASES_URL,
  unpackRelease,
} from './prowlarr-install.js';

// Step 6.2 (Decisions #45, #47): stream installs, starts, stops and updates
// its own Prowlarr, out of sight, in DOWNLOAD_DIR/.prowlarr. It runs as a
// child process on 127.0.0.1 with a key only stream knows, with the settings
// the 6.0 trial found on Oli's Mac.

const execFileAsync = promisify(execFile);

// Kept in DOWNLOAD_DIR, next to the saved torrents and settings.
export const PROWLARR_DIR = '.prowlarr';
export const PROWLARR_PORT = 9696;
// The ports tried after 9696 when it is taken.
const PORTS_TRIED = 20;
export const UPDATE_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
// Up in under 2 s in the trial; a first start on a slow disk takes longer.
export const READY_TIMEOUT_MS = 60_000;
// Then it is left stopped and the error is shown.
export const MAX_RESTARTS = 3;
// A download cut off partway (a dropped connection, step 6.6) is tried this
// many times in all.
export const DOWNLOAD_TRIES = 3;
// A run this long counts as working, so later crashes start a new count.
const STEADY_MS = 10 * 60 * 1000;
const RESTART_DELAY_MS = 1000;
// SIGTERM stopped it in 0.2 s in the trial.
const STOP_TIMEOUT_MS = 5000;
const OUTPUT_LINES = 20;

export type ProwlarrState =
  // Search is off, or stream is stopping.
  | 'off'
  // No Prowlarr build for this computer.
  | 'unsupported'
  | 'installing'
  | 'updating'
  | 'starting'
  | 'running'
  // It couldn't be installed or kept running; error says why.
  | 'failed';

export interface ProwlarrStatus {
  state: ProwlarrState;
  // The installed release, e.g. 3.2.1.5871.
  version: string | null;
  // While installing or updating.
  progress: DownloadProgress | null;
  error: string | null;
}

// What is kept in DOWNLOAD_DIR/.prowlarr/state.json. The key never leaves
// the server.
interface SavedState {
  version: string | null;
  apiKey: string;
  // When GitHub was last asked for a newer release (ms since 1970).
  checkedAt: number;
}

export interface ProwlarrRunnerOptions {
  // DOWNLOAD_DIR/.prowlarr.
  dir: string;
  // Prowlarr's name for this computer's build; null where there is none.
  build?: string | null;
  fetch?: typeof fetch;
  releasesUrl?: string;
  now?: () => number;
  log?: (message: string) => void;
  port?: number;
  readyTimeoutMs?: number;
  restartDelayMs?: number;
  // How long a stopped Prowlarr has after SIGTERM before SIGKILL.
  stopTimeoutMs?: number;
}

// Why search can't run now, in the words the Search page shows.
export function reasonFor(status: ProwlarrStatus): string {
  switch (status.state) {
    case 'off':
      return 'Search is off. Turn it on in Settings';
    case 'unsupported':
      return 'Search isn’t available on this computer';
    case 'installing':
      return 'Search is starting, about a minute';
    case 'updating':
    case 'starting':
      return 'Search is starting';
    case 'running':
      return '';
    case 'failed':
      return `Search stopped: ${status.error ?? 'Prowlarr failed'}`;
  }
}

function errorText(err: unknown): string {
  if (err instanceof InstallError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

// The error and every cause behind it, for the log: fetch's "terminated"
// says nothing without its cause.
export function errorChain(err: unknown): string {
  const parts: string[] = [];
  let next: unknown = err;
  for (
    let depth = 0;
    next !== undefined && next !== null && depth < 5;
    depth++
  ) {
    if (next instanceof Error) {
      const code = (next as NodeJS.ErrnoException).code;
      parts.push(
        `${next.name}: ${next.message || '(no message)'}${code ? ` [${code}]` : ''}`,
      );
      next = next.cause;
    } else {
      parts.push(String(next));
      break;
    }
  }
  return parts.join(' <- ');
}

export class ProwlarrRunner {
  readonly dir: string;
  readonly #build: string | null;
  readonly #fetch: typeof fetch;
  readonly #releasesUrl: string;
  readonly #now: () => number;
  readonly #log: (message: string) => void;
  readonly #firstPort: number;
  readonly #readyTimeoutMs: number;
  readonly #restartDelayMs: number;
  readonly #stopTimeoutMs: number;
  readonly #listeners: ((status: ProwlarrStatus) => void)[] = [];

  #status: ProwlarrStatus = {
    state: 'off',
    version: null,
    progress: null,
    error: null,
  };
  #saved: SavedState | null = null;
  #client: Prowlarr | null = null;
  #child: ChildProcess | null = null;
  #wanted = false;
  #changes: Promise<void> = Promise.resolve();
  // Aborts an install or a wait for Prowlarr when search is turned off.
  #abort: AbortController | null = null;
  #restarts = 0;
  #restartTimer: NodeJS.Timeout | null = null;
  #output: string[] = [];

  constructor({
    dir,
    build = prowlarrBuild(),
    fetch: fetchImpl = fetch,
    releasesUrl = RELEASES_URL,
    now = Date.now,
    log = console.log,
    port = PROWLARR_PORT,
    readyTimeoutMs = READY_TIMEOUT_MS,
    restartDelayMs = RESTART_DELAY_MS,
    stopTimeoutMs = STOP_TIMEOUT_MS,
  }: ProwlarrRunnerOptions) {
    this.dir = dir;
    this.#build = build;
    this.#fetch = fetchImpl;
    this.#releasesUrl = releasesUrl;
    this.#now = now;
    this.#log = log;
    this.#firstPort = port;
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#restartDelayMs = restartDelayMs;
    this.#stopTimeoutMs = stopTimeoutMs;
    if (!build) this.#status = { ...this.#status, state: 'unsupported' };
  }

  get #dataDir(): string {
    return join(this.dir, 'data');
  }

  get #appDir(): string {
    return join(this.dir, 'app');
  }

  get #pidFile(): string {
    return join(this.dir, 'running.json');
  }

  status(): ProwlarrStatus {
    return this.#status;
  }

  // The running Prowlarr's search client, or null.
  client(): Prowlarr | null {
    return this.#status.state === 'running' ? this.#client : null;
  }

  reason(): string {
    return reasonFor(this.#status);
  }

  onChange(listener: (status: ProwlarrStatus) => void): void {
    this.#listeners.push(listener);
  }

  // Turns search on or off. Changes run one at a time; turning it off stops
  // a download or start at once.
  setOn(on: boolean): Promise<void> {
    this.#wanted = on;
    if (!on) this.#abort?.abort();
    this.#changes = this.#changes
      .then(() => (this.#wanted ? this.#start() : this.#stop()))
      .catch((err) => {
        this.#log(`Prowlarr: ${errorText(err)}`);
      });
    return this.#changes;
  }

  // Stops Prowlarr, e.g. when stream shuts down.
  stop(): Promise<void> {
    return this.setOn(false);
  }

  // Stops Prowlarr and deletes its program and data (6.4's Remove button).
  async remove(): Promise<void> {
    await this.stop();
    await rm(this.dir, { recursive: true, force: true });
    this.#saved = null;
    this.#set({ version: null, error: null });
  }

  #set(change: Partial<ProwlarrStatus>): void {
    this.#status = { ...this.#status, ...change };
    for (const listener of this.#listeners) listener(this.#status);
  }

  #fail(error: string, cause?: unknown): void {
    this.#log(
      cause === undefined
        ? `Prowlarr: ${error}`
        : `Prowlarr: ${error} (${errorChain(cause)})`,
    );
    this.#set({ state: 'failed', progress: null, error });
  }

  async #start(): Promise<void> {
    if (!this.#build) return;
    if (this.#child || this.#restartTimer) return;
    this.#restarts = 0;
    const abort = new AbortController();
    this.#abort = abort;
    this.#set({ state: 'starting', error: null, progress: null });
    try {
      await mkdir(this.dir, { recursive: true });
      const saved = await this.#loadState();
      await this.#stopStale();
      await this.#install(saved, abort.signal);
      if (abort.signal.aborted) return;
      await this.#launch(abort.signal);
    } catch (err) {
      if (abort.signal.aborted) return;
      this.#fail(errorText(err), err);
    } finally {
      if (this.#abort === abort) this.#abort = null;
    }
  }

  async #loadState(): Promise<SavedState> {
    if (this.#saved) return this.#saved;
    const path = join(this.dir, 'state.json');
    let saved: Partial<SavedState> = {};
    try {
      saved = JSON.parse(await readFile(path, 'utf8')) as Partial<SavedState>;
    } catch {
      // First run, or unreadable: start again with a new key.
    }
    const state: SavedState = {
      version: typeof saved.version === 'string' ? saved.version : null,
      apiKey:
        typeof saved.apiKey === 'string' && /^[0-9a-f]{32}$/.test(saved.apiKey)
          ? saved.apiKey
          : randomBytes(16).toString('hex'),
      checkedAt: typeof saved.checkedAt === 'number' ? saved.checkedAt : 0,
    };
    this.#saved = state;
    await this.#saveState();
    this.#set({ version: state.version });
    return state;
  }

  async #saveState(): Promise<void> {
    if (!this.#saved) return;
    const path = join(this.dir, 'state.json');
    await writeFileAtomically(
      path,
      `${JSON.stringify(this.#saved, null, 2)}\n`,
    );
  }

  // Installs Prowlarr if it isn't, and puts a newer release in place at most
  // once a week, before Prowlarr starts (Decision #47).
  async #install(saved: SavedState, signal: AbortSignal): Promise<void> {
    const binary = join(this.#appDir, BINARY_PATH);
    const installed =
      saved.version !== null &&
      (await access(binary).then(
        () => true,
        () => false,
      ));
    if (installed && this.#now() - saved.checkedAt < UPDATE_EVERY_MS) return;
    let release: Awaited<ReturnType<typeof latestRelease>>;
    try {
      release = await latestRelease(this.#build as string, {
        fetch: this.#fetch,
        url: this.#releasesUrl,
        signal,
      });
    } catch (err) {
      if (!installed) throw err;
      // Try again at the next start; the installed one still runs.
      this.#log(`Prowlarr: no update check (${errorText(err)})`);
      return;
    }
    saved.checkedAt = this.#now();
    if (installed && !isNewer(release.version, saved.version as string)) {
      await this.#saveState();
      return;
    }
    this.#set({
      state: installed ? 'updating' : 'installing',
      progress: { received: 0, total: release.size },
    });
    this.#log(
      installed
        ? `Prowlarr: updating ${saved.version} to ${release.version}`
        : `Prowlarr: downloading ${release.name} from GitHub`,
    );
    const file = join(this.dir, 'download.tar.gz');
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          await downloadRelease(release, file, {
            fetch: this.#fetch,
            signal,
            onProgress: (progress) => this.#set({ progress }),
          });
          break;
        } catch (err) {
          if (
            !(err instanceof DownloadInterrupted) ||
            signal.aborted ||
            attempt >= DOWNLOAD_TRIES
          ) {
            throw err;
          }
          this.#log(
            `Prowlarr: ${errorChain(err)}; trying again (${attempt + 1} of ${DOWNLOAD_TRIES})`,
          );
          this.#set({ progress: { received: 0, total: release.size } });
        }
      }
      await unpackRelease(file, this.#appDir);
    } catch (err) {
      if (signal.aborted) throw err;
      if (!installed) throw err;
      this.#log(
        `Prowlarr: update failed, keeping ${saved.version} (${errorText(err)})`,
      );
      await this.#saveState();
      return;
    } finally {
      await rm(file, { force: true });
    }
    saved.version = release.version;
    await this.#saveState();
    this.#set({ state: 'starting', version: release.version, progress: null });
    this.#log(`Prowlarr: ${release.version} installed in ${this.#appDir}`);
  }

  // A Prowlarr left running by a stream that crashed or was killed. Only a
  // process started with this data folder is stopped, so a reused PID or a
  // Prowlarr of the user's own is left alone.
  async #stopStale(): Promise<void> {
    let pid: unknown;
    try {
      pid = (
        JSON.parse(await readFile(this.#pidFile, 'utf8')) as { pid?: unknown }
      ).pid;
    } catch {
      return;
    }
    if (Number.isSafeInteger(pid) && Number(pid) > 0) {
      const args = await execFileAsync('ps', ['-p', String(pid), '-o', 'args='])
        .then(({ stdout }) => stdout)
        .catch(() => '');
      if (args.includes(`-data=${this.#dataDir}`)) {
        this.#log(`Prowlarr: stopping the one left running (PID ${pid})`);
        await killAndWait(Number(pid), this.#stopTimeoutMs);
      }
    }
    await rm(this.#pidFile, { force: true });
  }

  async #launch(signal: AbortSignal): Promise<void> {
    const saved = this.#saved as SavedState;
    const port = await freePort(this.#firstPort);
    if (port !== this.#firstPort) {
      this.#log(`Prowlarr: port ${this.#firstPort} is in use, using ${port}`);
    }
    await mkdir(this.#dataDir, { recursive: true });
    this.#output = [];
    const startedAt = this.#now();
    const child = spawn(
      join(this.#appDir, BINARY_PATH),
      ['-nobrowser', `-data=${this.#dataDir}`],
      {
        env: {
          ...process.env,
          // The 6.0 trial's settings: on 127.0.0.1 only, the API key stream
          // chose, and a login nobody can pass, as without one
          // /initialize.json hands out the key.
          PROWLARR__SERVER__BINDADDRESS: '127.0.0.1',
          PROWLARR__SERVER__PORT: String(port),
          PROWLARR__AUTH__APIKEY: saved.apiKey,
          PROWLARR__AUTH__METHOD: 'Basic',
          PROWLARR__AUTH__REQUIRED: 'Enabled',
          // Its own updater stops every Prowlarr and restarts detached
          // (Decision #47); stream updates it instead.
          PROWLARR__UPDATE__MECHANISM: 'External',
          PROWLARR__UPDATE__AUTOMATICALLY: 'False',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    this.#child = child;
    // If stream exits without stopping it (an uncaught error), so does
    // Prowlarr. A kill -9 of stream is caught by the PID file next start.
    const orphan = () => child.kill('SIGKILL');
    process.once('exit', orphan);
    child.once('exit', () => process.off('exit', orphan));
    const keep = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) this.#output.push(line.trim());
      }
      this.#output.splice(0, this.#output.length - OUTPUT_LINES);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const exited = new Promise<string>((resolve) => {
      child.once('error', (err) => resolve(errorText(err)));
      child.once('exit', (code, sig) =>
        resolve(
          sig ? `Prowlarr was stopped (${sig})` : `Prowlarr exited (${code})`,
        ),
      );
    });
    void exited.then((why) => this.#exited(child, why, startedAt));
    if (child.pid) {
      await writeFile(this.#pidFile, `${JSON.stringify({ pid: child.pid })}\n`);
    }

    const url = `http://127.0.0.1:${port}`;
    const ready = await this.#waitUntilUp(url, signal, exited);
    if (!ready || this.#child !== child) return;
    // Another Prowlarr that freePort missed answers /ping too, but not with
    // this key.
    if (await this.#refusesKey(url, saved.apiKey, signal)) {
      this.#log(
        `Prowlarr: something else on port ${port} refused stream's key, stopping ours`,
      );
      await this.#kill();
      this.#fail(
        `another program, perhaps your own Prowlarr, is using port ${port}`,
      );
      return;
    }
    if (this.#child !== child) return;
    this.#client = new Prowlarr({
      url,
      apiKey: saved.apiKey,
      fetch: this.#fetch,
    });
    this.#set({ state: 'running', error: null, progress: null });
    this.#log(`Prowlarr ${saved.version} running for search on ${url}`);
  }

  // Polls /ping until it answers, Prowlarr exits or the wait is too long.
  async #waitUntilUp(
    url: string,
    signal: AbortSignal,
    exited: Promise<string>,
  ): Promise<boolean> {
    let gone = false;
    void exited.then(() => {
      gone = true;
    });
    const deadline = this.#now() + this.#readyTimeoutMs;
    while (!gone && !signal.aborted) {
      try {
        const res = await this.#fetch(`${url}/ping`, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
        });
        void res.body?.cancel();
        if (res.ok) return true;
      } catch {
        // Not up yet.
      }
      if (this.#now() > deadline) {
        this.#log('Prowlarr: not answering, stopping it');
        await this.#kill();
        this.#fail('Prowlarr didn’t start');
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  }

  // Whether what answers on `url` turns down stream's key, i.e. isn't the
  // Prowlarr stream started. Any other answer, or none, is left to search.
  async #refusesKey(
    url: string,
    apiKey: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      const res = await this.#fetch(`${url}/api/v1/system/status`, {
        headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      void res.body?.cancel();
      return res.status === 401;
    } catch {
      return false;
    }
  }

  #exited(child: ChildProcess, why: string, startedAt: number): void {
    if (this.#child !== child) return;
    this.#child = null;
    this.#client = null;
    void rm(this.#pidFile, { force: true });
    if (!this.#wanted || this.#status.state === 'failed') return;
    if (this.#now() - startedAt > STEADY_MS) this.#restarts = 0;
    const last = this.#output.at(-1);
    const detail = last ? `${why}: ${last.slice(0, 200)}` : why;
    if (this.#restarts >= MAX_RESTARTS) {
      this.#fail(`${detail}. Turn search off and on in Settings to try again`);
      return;
    }
    this.#restarts++;
    this.#log(
      `${detail}; restarting it (${this.#restarts} of ${MAX_RESTARTS})`,
    );
    this.#set({ state: 'starting' });
    this.#restartTimer = setTimeout(() => {
      this.#restartTimer = null;
      if (!this.#wanted) return;
      const abort = new AbortController();
      this.#abort = abort;
      this.#changes = this.#changes
        .then(() => this.#launch(abort.signal))
        .catch((err) => {
          if (!abort.signal.aborted) this.#fail(errorText(err));
        })
        .finally(() => {
          if (this.#abort === abort) this.#abort = null;
        });
    }, this.#restartDelayMs);
    this.#restartTimer.unref?.();
  }

  async #stop(): Promise<void> {
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer);
      this.#restartTimer = null;
    }
    await this.#kill();
    if (this.#build) this.#set({ state: 'off', progress: null, error: null });
  }

  async #kill(): Promise<void> {
    const child = this.#child;
    if (!child) return;
    this.#child = null;
    this.#client = null;
    if (child.exitCode === null && child.signalCode === null) {
      const done = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      const timer = setTimeout(
        () => child.kill('SIGKILL'),
        this.#stopTimeoutMs,
      );
      await done;
      clearTimeout(timer);
    }
    await rm(this.#pidFile, { force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function killAndWait(pid: number, timeoutMs: number): Promise<void> {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  while (alive(pid)) {
    if (Date.now() > deadline) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        return;
      }
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// `first` if it is free, else the next free one. Free means nothing answers
// on it and it can be listened on both on 127.0.0.1 and on the IPv6
// wildcard: a Prowlarr of the user's own on [::]:9696 doesn't stop a Mac
// listening on 127.0.0.1:9696 too (step 6.6).
export async function freePort(first: number): Promise<number> {
  for (let port = first; port < first + PORTS_TRIED; port++) {
    if (await portFree(port)) return port;
  }
  throw new Error(
    `ports ${first} to ${first + PORTS_TRIED - 1} are all in use`,
  );
}

export async function portFree(port: number): Promise<boolean> {
  if (await answers(port, '127.0.0.1')) return false;
  if (await answers(port, '::1')) return false;
  if (!(await canListen(port, '127.0.0.1'))) return false;
  return canListen(port, '::');
}

// Where IPv6 is off, '::' can't be listened on at all, which doesn't make
// the port taken.
const NO_IPV6 = new Set(['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT']);

function canListen(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (err: NodeJS.ErrnoException) =>
      resolve(host === '::' && NO_IPV6.has(err.code ?? '')),
    );
    server.listen(port, host, () => server.close(() => resolve(true)));
  });
}

// Whether something accepts a connection on host:port.
function answers(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    const done = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}
