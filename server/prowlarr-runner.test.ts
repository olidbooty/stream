import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  freePort,
  ProwlarrRunner,
  type ProwlarrStatus,
  portFree,
  reasonFor,
} from './prowlarr-runner.js';

// Step 6.2: the cloud can't download Prowlarr, so these tests run a stand-in:
// a small Node program named Prowlarr, packed as Prowlarr packs its releases
// (Prowlarr/Prowlarr in a .tar.gz) and served by a fake GitHub. It answers
// /ping and /api/v1/search like the real one in the 6.0 trial, checks the
// API key, and notes each start's arguments and PROWLARR__ settings.

const BUILD = 'linux-core-x64';
const RELEASES =
  'https://api.github.com/repos/Prowlarr/Prowlarr/releases/latest';
const NO_RESULTS = new URL(
  '../test/fixtures/prowlarr/search-no-results.json',
  import.meta.url,
).pathname;

// Whether this computer can listen on IPv6 at all.
const IPV6 = await new Promise<boolean>((resolve) => {
  const probe = createServer();
  probe.once('error', () => resolve(false));
  probe.listen(0, '::', () => probe.close(() => resolve(true)));
});

// The stand-in. A file "mode" in its data folder makes it crash at start
// ("crash") or never answer /ping ("hang").
const standIn = (version: string) => `#!/usr/bin/env node
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const data = process.argv.find((arg) => arg.startsWith('-data=')).slice(6);
fs.mkdirSync(data, { recursive: true });
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.startsWith('PROWLARR__')),
);
fs.appendFileSync(
  path.join(data, 'starts.jsonl'),
  JSON.stringify({ pid: process.pid, version: ${JSON.stringify(version)}, args: process.argv.slice(2), env }) + '\\n',
);
const modeFile = path.join(data, 'mode');
const mode = fs.existsSync(modeFile) ? fs.readFileSync(modeFile, 'utf8').trim() : 'ok';
if (mode === 'crash') {
  console.error('[Fatal] stand-in crashed on purpose');
  process.exit(3);
}
const server = http.createServer((req, res) => {
  if (req.url === '/ping') {
    if (mode !== 'hang') res.end('{"status":"OK"}');
    return;
  }
  if (req.headers['x-api-key'] !== env.PROWLARR__AUTH__APIKEY) {
    res.statusCode = 401;
    return res.end();
  }
  if (req.url.startsWith('/api/v1/search')) {
    res.setHeader('content-type', 'application/json');
    return res.end(fs.readFileSync(${JSON.stringify(NO_RESULTS)}));
  }
  res.statusCode = 404;
  res.end();
});
server.listen(Number(env.PROWLARR__SERVER__PORT), env.PROWLARR__SERVER__BINDADDRESS);
process.on('SIGTERM', () => process.exit(0));
`;

interface Release {
  version: string;
  tarball: Buffer;
  sha256: string;
}

function packRelease(work: string, version: string): Release {
  const root = mkdtempSync(join(work, 'pack-'));
  mkdirSync(join(root, 'Prowlarr'));
  writeFileSync(join(root, 'Prowlarr', 'Prowlarr'), standIn(version));
  chmodSync(join(root, 'Prowlarr', 'Prowlarr'), 0o755);
  const file = join(root, 'release.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', root, 'Prowlarr']);
  const tarball = readFileSync(file);
  return {
    version,
    tarball,
    sha256: createHash('sha256').update(tarball).digest('hex'),
  };
}

interface Starts {
  pid: number;
  version: string;
  args: string[];
  env: Record<string, string>;
}

function starts(dir: string): Starts[] {
  const file = join(dir, 'data', 'starts.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Starts);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error('not yet');
    },
    { timeout: ms, interval: 20 },
  );
}

describe('ProwlarrRunner with a stand-in Prowlarr', () => {
  let work: string;
  let dir: string;
  let port: number;
  let release: Release;
  let gitHub: ReturnType<typeof vi.fn<(url: string) => void>>;
  let runners: ProwlarrRunner[];
  let logs: string[];
  // What the fake GitHub sends instead, per test.
  let digest: () => string;
  let redirectTo: string;

  // A fake GitHub in front of the real fetch, which reaches the stand-in.
  const fakeFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('http://127.0.0.1')) return fetch(input, init);
    gitHub(url);
    if (url === RELEASES) {
      const name = `Prowlarr.master.${release.version}.${BUILD}.tar.gz`;
      return Response.json({
        tag_name: `v${release.version}`,
        assets: [
          {
            name,
            size: release.tarball.length,
            digest: digest(),
            browser_download_url: `https://github.com/Prowlarr/Prowlarr/releases/download/v${release.version}/${name}`,
          },
        ],
      });
    }
    if (url.startsWith('https://github.com/')) {
      return new Response(null, {
        status: 302,
        headers: { location: redirectTo },
      });
    }
    if (url.startsWith('https://release-assets.githubusercontent.com/')) {
      return new Response(new Uint8Array(release.tarball), {
        headers: { 'content-length': String(release.tarball.length) },
      });
    }
    throw new Error(`no fake for ${url}`);
  }) as typeof fetch;

  const runner = (
    options: Partial<ConstructorParameters<typeof ProwlarrRunner>[0]> = {},
  ) => {
    const made = new ProwlarrRunner({
      dir,
      build: BUILD,
      fetch: fakeFetch,
      port,
      restartDelayMs: 10,
      stopTimeoutMs: 2000,
      log: (line) => logs.push(line),
      ...options,
    });
    runners.push(made);
    return made;
  };

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'stream-prowlarr-'));
    dir = join(work, 'downloads', '.prowlarr');
    // Away from 9696, in case a real Prowlarr runs here.
    port = 20_000 + Math.floor(Math.random() * 20_000);
    release = packRelease(work, '3.2.1.5871');
    gitHub = vi.fn<(url: string) => void>();
    runners = [];
    logs = [];
    digest = () => `sha256:${release.sha256}`;
    redirectTo =
      'https://release-assets.githubusercontent.com/github-production-release-asset/1';
  });

  afterEach(async () => {
    for (const made of runners) await made.stop();
    rmSync(work, { recursive: true, force: true });
  });

  it('downloads Prowlarr on first use, checks it and starts it locked down', async () => {
    const prowlarr = runner();
    const seen: ProwlarrStatus['state'][] = [];
    prowlarr.onChange((status) => {
      if (seen.at(-1) !== status.state) seen.push(status.state);
    });
    expect(prowlarr.reason()).toBe('Search is off. Turn it on in Settings');

    await prowlarr.setOn(true);

    expect(seen).toEqual(['starting', 'installing', 'starting', 'running']);
    expect(prowlarr.status()).toEqual({
      state: 'running',
      version: '3.2.1.5871',
      progress: null,
      error: null,
    });
    const [start] = starts(dir);
    expect(start.args).toEqual(['-nobrowser', `-data=${join(dir, 'data')}`]);
    const key = JSON.parse(
      readFileSync(join(dir, 'state.json'), 'utf8'),
    ).apiKey;
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(start.env).toEqual({
      PROWLARR__SERVER__BINDADDRESS: '127.0.0.1',
      PROWLARR__SERVER__PORT: String(port),
      PROWLARR__AUTH__APIKEY: key,
      PROWLARR__AUTH__METHOD: 'Basic',
      PROWLARR__AUTH__REQUIRED: 'Enabled',
      PROWLARR__UPDATE__MECHANISM: 'External',
      PROWLARR__UPDATE__AUTOMATICALLY: 'False',
    });
    // The key is never in what the page can read.
    expect(JSON.stringify(prowlarr.status())).not.toContain(key);
    expect(JSON.parse(readFileSync(join(dir, 'running.json'), 'utf8'))).toEqual(
      {
        pid: start.pid,
      },
    );
    expect(existsSync(join(dir, 'download.tar.gz'))).toBe(false);
    // Searches go to it with the key.
    const results = await prowlarr
      .client()
      ?.search({ query: 'nothing', kind: 'any', season: null, episode: null });
    expect(results).toEqual([]);
  });

  it('stops Prowlarr when search is turned off, and starts it again without downloading', async () => {
    const prowlarr = runner();
    await prowlarr.setOn(true);
    const [first] = starts(dir);

    await prowlarr.setOn(false);
    expect(alive(first.pid)).toBe(false);
    expect(prowlarr.status().state).toBe('off');
    expect(prowlarr.client()).toBeNull();
    expect(existsSync(join(dir, 'running.json'))).toBe(false);

    gitHub.mockClear();
    await prowlarr.setOn(true);
    expect(prowlarr.status().state).toBe('running');
    // Checked this week already.
    expect(gitHub).not.toHaveBeenCalled();
    expect(starts(dir)).toHaveLength(2);
  });

  it('keeps the same API key across restarts of stream', async () => {
    await runner().setOn(true);
    const key = starts(dir)[0].env.PROWLARR__AUTH__APIKEY;
    await runners[0].stop();
    await runner().setOn(true);
    expect(starts(dir)[1].env.PROWLARR__AUTH__APIKEY).toBe(key);
  });

  it('refuses a download whose sha256 doesn’t match GitHub’s digest', async () => {
    digest = () => `sha256:${'0'.repeat(64)}`;
    const prowlarr = runner();
    await prowlarr.setOn(true);
    expect(prowlarr.status().state).toBe('failed');
    expect(prowlarr.reason()).toContain('doesn’t match GitHub’s sha256');
    expect(existsSync(join(dir, 'app'))).toBe(false);
    expect(starts(dir)).toEqual([]);
  });

  it('refuses a release GitHub lists without a digest', async () => {
    digest = () => '';
    const prowlarr = runner();
    await prowlarr.setOn(true);
    expect(prowlarr.reason()).toContain('no sha256');
    expect(gitHub).toHaveBeenCalledTimes(1);
  });

  it('stops a download that is redirected away from GitHub', async () => {
    redirectTo = 'https://example.com/Prowlarr.tar.gz';
    const prowlarr = runner();
    await prowlarr.setOn(true);
    expect(prowlarr.reason()).toBe(
      'Search stopped: The download left GitHub, so it was stopped',
    );
    expect(gitHub).not.toHaveBeenCalledWith(
      'https://example.com/Prowlarr.tar.gz',
    );
  });

  it('restarts Prowlarr when it dies', async () => {
    const prowlarr = runner();
    await prowlarr.setOn(true);
    const [first] = starts(dir);

    process.kill(first.pid, 'SIGKILL');
    await until(
      () => starts(dir).length === 2 && prowlarr.status().state === 'running',
    );
    expect(alive(starts(dir)[1].pid)).toBe(true);
    expect(logs.some((line) => line.includes('restarting it (1 of 3)'))).toBe(
      true,
    );
  });

  it('gives up after 3 restarts and says why', async () => {
    const prowlarr = runner();
    await prowlarr.setOn(true);
    writeFileSync(join(dir, 'data', 'mode'), 'crash');
    process.kill(starts(dir)[0].pid, 'SIGKILL');

    await until(() => prowlarr.status().state === 'failed');
    // The first start, then 3 restarts that crashed.
    expect(starts(dir)).toHaveLength(4);
    expect(prowlarr.reason()).toBe(
      'Search stopped: Prowlarr exited (3): [Fatal] stand-in crashed on purpose. Turn search off and on in Settings to try again',
    );
    expect(prowlarr.client()).toBeNull();

    // Turning it off and on tries again.
    rmSync(join(dir, 'data', 'mode'));
    await prowlarr.setOn(false);
    await prowlarr.setOn(true);
    expect(prowlarr.status().state).toBe('running');
  });

  it('stops a Prowlarr that never answers', async () => {
    const prowlarr = runner({ readyTimeoutMs: 300 });
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'mode'), 'hang');
    await prowlarr.setOn(true);
    expect(prowlarr.reason()).toBe('Search stopped: Prowlarr didn’t start');
    expect(alive(starts(dir)[0].pid)).toBe(false);
  });

  it('stops the Prowlarr a crashed stream left running before starting its own', async () => {
    await runner().setOn(true);
    await runners[0].stop();
    // As if stream had been killed with Prowlarr still up.
    const binary = join(dir, 'app', 'Prowlarr', 'Prowlarr');
    const left = spawn(binary, ['-nobrowser', `-data=${join(dir, 'data')}`], {
      env: { ...process.env, PROWLARR__SERVER__PORT: String(port + 1) },
      stdio: 'ignore',
    });
    writeFileSync(join(dir, 'running.json'), JSON.stringify({ pid: left.pid }));
    await until(() => starts(dir).length === 2);

    const prowlarr = runner();
    await prowlarr.setOn(true);
    expect(alive(left.pid as number)).toBe(false);
    expect(prowlarr.status().state).toBe('running');
    expect(logs).toContain(
      `Prowlarr: stopping the one left running (PID ${left.pid})`,
    );
  });

  it('leaves alone a process that only reuses the PID', async () => {
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'running.json'),
      JSON.stringify({ pid: other.pid }),
    );
    const prowlarr = runner();
    await prowlarr.setOn(true);
    expect(alive(other.pid as number)).toBe(true);
    other.kill();
  });

  it('uses the next port when its port is taken', async () => {
    const taken: Server = createServer();
    await new Promise<void>((resolve) =>
      taken.listen(port, '127.0.0.1', resolve),
    );
    try {
      const prowlarr = runner();
      await prowlarr.setOn(true);
      expect(prowlarr.status().state).toBe('running');
      expect(starts(dir)[0].env.PROWLARR__SERVER__PORT).toBe(String(port + 1));
      expect(logs).toContain(
        `Prowlarr: port ${port} is in use, using ${port + 1}`,
      );
    } finally {
      taken.close();
    }
  });

  // Skipped where IPv6 is off, as in the cloud sandbox.
  it.skipIf(!IPV6)(
    'skips a port taken on the IPv6 wildcard only (step 6.6)',
    async () => {
      const taken: Server = createServer();
      await new Promise<void>((resolve) => taken.listen(port, '::', resolve));
      try {
        expect(await portFree(port)).toBe(false);
        expect(await freePort(port)).toBe(port + 1);
      } finally {
        taken.close();
      }
    },
  );

  it('skips a port where something answers, even if it could be listened on', async () => {
    const taken: Server = createServer();
    await new Promise<void>((resolve) =>
      taken.listen(port, '127.0.0.1', resolve),
    );
    try {
      expect(await portFree(port)).toBe(false);
    } finally {
      taken.close();
    }
    expect(await portFree(port)).toBe(true);
  });

  it('stops and says so when another Prowlarr answers with a different key', async () => {
    // As if another Prowlarr took the port after it was checked: it
    // answers /ping but refuses stream's key.
    const stranger = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (String(input).endsWith('/api/v1/system/status')) {
        return new Response(null, { status: 401 });
      }
      return fakeFetch(input, init);
    }) as typeof fetch;
    const prowlarr = runner({ fetch: stranger });
    await prowlarr.setOn(true);
    expect(prowlarr.status()).toMatchObject({
      state: 'failed',
      error: `another program, perhaps your own Prowlarr, is using port ${port}`,
    });
    expect(prowlarr.client()).toBeNull();
    const [start] = starts(dir);
    await until(() => !alive(start.pid));
  });

  describe('a download cut off partway (step 6.6)', () => {
    const cutOff = (times: number) => {
      let left = times;
      return (async (input: string | URL | Request, init?: RequestInit) => {
        if (
          String(input).startsWith(
            'https://release-assets.githubusercontent.com/',
          ) &&
          left > 0
        ) {
          left--;
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(10));
                controller.error(
                  new TypeError('terminated', {
                    cause: Object.assign(new Error('other side closed'), {
                      code: 'UND_ERR_SOCKET',
                    }),
                  }),
                );
              },
            }),
          );
        }
        return fakeFetch(input, init);
      }) as typeof fetch;
    };
    const cause =
      'DownloadInterrupted: The Prowlarr download was interrupted after 0 MB <- TypeError: terminated <- Error: other side closed [UND_ERR_SOCKET]';

    it('is tried again, and the reason logged', async () => {
      const prowlarr = runner({ fetch: cutOff(2) });
      await prowlarr.setOn(true);
      expect(prowlarr.status().state).toBe('running');
      expect(logs).toContain(`Prowlarr: ${cause}; trying again (2 of 3)`);
      expect(logs).toContain(`Prowlarr: ${cause}; trying again (3 of 3)`);
    });

    it('fails after 3 tries with a plain reason, and logs the cause', async () => {
      const prowlarr = runner({ fetch: cutOff(3) });
      await prowlarr.setOn(true);
      expect(prowlarr.status()).toMatchObject({
        state: 'failed',
        error: 'The Prowlarr download was interrupted after 0 MB',
      });
      expect(logs).toContain(
        `Prowlarr: The Prowlarr download was interrupted after 0 MB (${cause})`,
      );
      expect(existsSync(join(dir, 'download.tar.gz'))).toBe(false);
      expect(starts(dir)).toEqual([]);
    });
  });

  describe('updates (Decision #47)', () => {
    let now: number;

    beforeEach(async () => {
      now = Date.parse('2026-12-28T12:00:00Z');
      await runner({ now: () => now }).setOn(true);
      await runners[0].stop();
    });

    it('asks GitHub at most once a week', async () => {
      gitHub.mockClear();
      now += 6 * 24 * 60 * 60 * 1000;
      await runner({ now: () => now }).setOn(true);
      expect(gitHub).not.toHaveBeenCalled();
    });

    it('puts a newer release in place before starting, a week later', async () => {
      release = packRelease(work, '3.3.0.6000');
      now += 7 * 24 * 60 * 60 * 1000;
      const prowlarr = runner({ now: () => now });
      const seen: string[] = [];
      prowlarr.onChange((status) => seen.push(status.state));
      await prowlarr.setOn(true);
      expect(seen).toContain('updating');
      expect(prowlarr.status()).toMatchObject({
        state: 'running',
        version: '3.3.0.6000',
      });
      expect(starts(dir).at(-1)?.version).toBe('3.3.0.6000');
      expect(existsSync(join(dir, 'app.old'))).toBe(false);
    });

    it('keeps the installed release when the update fails', async () => {
      release = packRelease(work, '3.3.0.6000');
      digest = () => `sha256:${'1'.repeat(64)}`;
      now += 8 * 24 * 60 * 60 * 1000;
      const prowlarr = runner({ now: () => now });
      await prowlarr.setOn(true);
      expect(prowlarr.status()).toMatchObject({
        state: 'running',
        version: '3.2.1.5871',
      });
      expect(starts(dir).at(-1)?.version).toBe('3.2.1.5871');
      expect(
        logs.some((line) =>
          line.startsWith('Prowlarr: update failed, keeping 3.2.1.5871'),
        ),
      ).toBe(true);
    });

    it('starts the installed release when GitHub doesn’t answer', async () => {
      now += 8 * 24 * 60 * 60 * 1000;
      const prowlarr = runner({
        now: () => now,
        releasesUrl: 'https://api.github.com/unreachable',
      });
      await prowlarr.setOn(true);
      expect(prowlarr.status().state).toBe('running');
    });
  });

  it('turning search off stops a download at once', async () => {
    let started!: () => void;
    const downloading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const stalling = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (url.startsWith('https://release-assets.githubusercontent.com/')) {
        started();
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(10));
              init?.signal?.addEventListener('abort', () =>
                controller.error(init.signal?.reason),
              );
            },
          }),
        );
      }
      return fakeFetch(input, init);
    }) as typeof fetch;
    const prowlarr = runner({ fetch: stalling });
    const on = prowlarr.setOn(true);
    await downloading;
    expect(prowlarr.status().state).toBe('installing');
    await prowlarr.setOn(false);
    await on;
    expect(prowlarr.status().state).toBe('off');
    expect(existsSync(join(dir, 'download.tar.gz'))).toBe(false);
    expect(starts(dir)).toEqual([]);
  });

  it('removes Prowlarr and its files', async () => {
    const prowlarr = runner();
    await prowlarr.setOn(true);
    const [start] = starts(dir);
    await prowlarr.remove();
    expect(alive(start.pid)).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect(prowlarr.status()).toEqual({
      state: 'off',
      version: null,
      progress: null,
      error: null,
    });
  });

  it('does nothing where Prowlarr has no build', async () => {
    const prowlarr = runner({ build: null });
    expect(prowlarr.status().state).toBe('unsupported');
    await prowlarr.setOn(true);
    expect(prowlarr.status().state).toBe('unsupported');
    expect(prowlarr.reason()).toBe('Search isn’t available on this computer');
    expect(gitHub).not.toHaveBeenCalled();
  });
});

describe('reasonFor', () => {
  it('says why search isn’t running in one line', () => {
    const status = (
      state: ProwlarrStatus['state'],
      error: string | null = null,
    ) => reasonFor({ state, version: null, progress: null, error });
    expect(status('installing')).toBe('Search is starting, about a minute');
    expect(status('starting')).toBe('Search is starting');
    expect(status('failed', 'port 9696 in use')).toBe(
      'Search stopped: port 9696 in use',
    );
  });
});
