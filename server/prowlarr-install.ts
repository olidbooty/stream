import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, constants, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

// Step 6.2 (Decision #45): stream downloads Prowlarr itself, only from
// Prowlarr's GitHub releases, and only a build whose sha256 matches the
// digest GitHub lists for it. Decision #47: stream, not Prowlarr's own
// updater, puts a newer release in place, while Prowlarr is stopped.

const run = promisify(execFile);

export const RELEASES_URL =
  'https://api.github.com/repos/Prowlarr/Prowlarr/releases/latest';
// GitHub's download links redirect to its asset hosts; nothing else is
// followed.
const DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
// The macOS x64 build was 98 MB in the 6.0 trial.
export const MAX_DOWNLOAD_BYTES = 400 * 1024 * 1024;
const MAX_REDIRECTS = 5;

// The build for this computer, as Prowlarr names its release files, or null
// where Prowlarr has none that stream can run.
export function prowlarrBuild(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  const os = { darwin: 'osx', linux: 'linux' }[platform as string];
  const cpu = { x64: 'x64', arm64: 'arm64' }[arch];
  return os && cpu ? `${os}-core-${cpu}` : null;
}

export interface ProwlarrRelease {
  // e.g. 3.2.1.5871
  version: string;
  name: string;
  url: string;
  size: number;
  // Lower-case hex.
  sha256: string;
}

export class InstallError extends Error {}

// The connection went partway through the download; trying again may work.
export class DownloadInterrupted extends InstallError {
  override name = 'DownloadInterrupted';
}

interface GitHubAsset {
  name?: unknown;
  size?: unknown;
  digest?: unknown;
  browser_download_url?: unknown;
}

// The newest release's file for `build`, from GitHub's releases API.
export async function latestRelease(
  build: string,
  {
    fetch: fetchImpl = fetch,
    url = RELEASES_URL,
    signal,
  }: { fetch?: typeof fetch; url?: string; signal?: AbortSignal } = {},
): Promise<ProwlarrRelease> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'stream',
      },
      signal,
    });
  } catch (err) {
    throw new InstallError('GitHub is not answering', { cause: err });
  }
  if (!res.ok) {
    throw new InstallError(
      `GitHub answered ${res.status} for Prowlarr’s releases`,
    );
  }
  const body = (await res.json()) as {
    tag_name?: unknown;
    assets?: GitHubAsset[];
  };
  const version =
    typeof body.tag_name === 'string' ? body.tag_name.replace(/^v/, '') : '';
  if (!/^\d+(\.\d+)+$/.test(version)) {
    throw new InstallError('GitHub sent no Prowlarr version');
  }
  const name = `Prowlarr.master.${version}.${build}.tar.gz`;
  const asset = (Array.isArray(body.assets) ? body.assets : []).find(
    (candidate) => candidate.name === name,
  );
  if (!asset)
    throw new InstallError(`Prowlarr ${version} has no ${build} build`);
  const digest =
    typeof asset.digest === 'string'
      ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest)
      : null;
  if (!digest) {
    throw new InstallError(
      `GitHub lists no sha256 for ${name}, so it isn’t used`,
    );
  }
  const download = String(asset.browser_download_url ?? '');
  if (!isDownloadUrl(download)) {
    throw new InstallError(`${name} isn’t on GitHub, so it isn’t used`);
  }
  return {
    version,
    name,
    url: download,
    size: typeof asset.size === 'number' ? asset.size : 0,
    sha256: digest[1].toLowerCase(),
  };
}

function isDownloadUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && DOWNLOAD_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

// Whether version a is newer than b, part by part.
export function isNewer(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

export interface DownloadProgress {
  received: number;
  total: number;
}

// Downloads the release to `file`, following GitHub's redirects only to its
// own hosts, and refuses it unless its sha256 matches.
export async function downloadRelease(
  release: ProwlarrRelease,
  file: string,
  {
    fetch: fetchImpl = fetch,
    onProgress,
    signal,
  }: {
    fetch?: typeof fetch;
    onProgress?: (progress: DownloadProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  let url = release.url;
  let res: Response | undefined;
  for (let hops = 0; ; hops++) {
    if (!isDownloadUrl(url)) {
      throw new InstallError('The download left GitHub, so it was stopped');
    }
    try {
      res = await fetchImpl(url, {
        headers: { 'User-Agent': 'stream' },
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      throw new InstallError('GitHub is not answering', { cause: err });
    }
    if (res.status < 300 || res.status >= 400) break;
    const location = res.headers.get('location');
    void res.body?.cancel();
    if (!location || hops >= MAX_REDIRECTS) {
      throw new InstallError('GitHub sent a broken download link');
    }
    url = new URL(location, url).href;
  }
  if (!res.ok || !res.body) {
    throw new InstallError(`GitHub answered ${res.status} for ${release.name}`);
  }
  const total = Number(res.headers.get('content-length')) || release.size || 0;
  if (total > MAX_DOWNLOAD_BYTES) {
    void res.body.cancel();
    throw new InstallError(`${release.name} is too big`);
  }
  const hash = createHash('sha256');
  const out = createWriteStream(file);
  const closed = new Promise<void>((resolve, reject) => {
    out.on('close', resolve);
    out.on('error', reject);
  });
  let received = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > MAX_DOWNLOAD_BYTES) {
        void reader.cancel().catch(() => {});
        throw new InstallError(`${release.name} is too big`);
      }
      hash.update(value);
      if (!out.write(value)) {
        await new Promise<void>((resolve) =>
          out.once('drain', () => resolve()),
        );
      }
      onProgress?.({ received, total });
    }
  } catch (err) {
    if (err instanceof InstallError || signal?.aborted) throw err;
    // fetch says only "terminated"; the cause, kept for the log, says why.
    throw new DownloadInterrupted(
      `The Prowlarr download was interrupted after ${Math.round(received / 1e6)} MB`,
      { cause: err },
    );
  } finally {
    out.end();
    await closed;
  }
  if (hash.digest('hex') !== release.sha256) {
    await rm(file, { force: true });
    throw new InstallError(
      `${release.name} doesn’t match GitHub’s sha256, so it wasn’t used`,
    );
  }
}

// Where the Prowlarr program is in an unpacked release.
export const BINARY_PATH = join('Prowlarr', 'Prowlarr');

// Unpacks a downloaded release into `dir`, replacing what was there. It goes
// to a new folder first, so a failed unpack leaves the old build in place.
export async function unpackRelease(
  file: string,
  dir: string,
): Promise<string> {
  const next = `${dir}.new`;
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { recursive: true });
  try {
    // --no-same-owner so files belong to the user running stream.
    await run('tar', ['--no-same-owner', '-xzf', file, '-C', next]);
    const binary = join(next, BINARY_PATH);
    await access(binary, constants.R_OK);
    await chmod(binary, 0o755);
  } catch (err) {
    await rm(next, { recursive: true, force: true });
    throw new InstallError('The Prowlarr download could not be unpacked', {
      cause: err,
    });
  }
  const old = `${dir}.old`;
  await rm(old, { recursive: true, force: true });
  await rename(dir, old).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
  await rename(next, dir);
  await rm(old, { recursive: true, force: true });
  return join(dir, BINARY_PATH);
}
