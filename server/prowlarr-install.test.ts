import { describe, expect, it } from 'vitest';
import { isNewer, latestRelease, prowlarrBuild } from './prowlarr-install.js';

// Step 6.2: which Prowlarr build stream downloads, and from where. The
// download itself is tested with a stand-in in prowlarr-runner.test.ts.

const answer = (body: unknown) =>
  (async () => Response.json(body)) as typeof fetch;
const ASSET = {
  name: 'Prowlarr.master.3.2.1.5871.osx-core-x64.tar.gz',
  size: 98_000_000,
  digest: `sha256:${'A'.repeat(64)}`,
  browser_download_url:
    'https://github.com/Prowlarr/Prowlarr/releases/download/v3.2.1.5871/Prowlarr.master.3.2.1.5871.osx-core-x64.tar.gz',
};

describe('prowlarrBuild', () => {
  it('names Prowlarr’s build for each computer stream runs on', () => {
    expect(prowlarrBuild('darwin', 'x64')).toBe('osx-core-x64');
    expect(prowlarrBuild('darwin', 'arm64')).toBe('osx-core-arm64');
    expect(prowlarrBuild('linux', 'x64')).toBe('linux-core-x64');
    expect(prowlarrBuild('linux', 'arm64')).toBe('linux-core-arm64');
    expect(prowlarrBuild('win32', 'x64')).toBeNull();
    expect(prowlarrBuild('linux', 'ia32')).toBeNull();
  });
});

describe('isNewer', () => {
  it('compares versions part by part', () => {
    expect(isNewer('3.2.1.5871', '3.1.0.5000')).toBe(true);
    expect(isNewer('3.10.0.1', '3.9.9.9')).toBe(true);
    expect(isNewer('3.2.1.5871', '3.2.1.5871')).toBe(false);
    expect(isNewer('3.2.1', '3.2.1.1')).toBe(false);
  });
});

describe('latestRelease', () => {
  it('finds this computer’s file and its sha256', async () => {
    const release = await latestRelease('osx-core-x64', {
      fetch: answer({ tag_name: 'v3.2.1.5871', assets: [ASSET] }),
    });
    expect(release).toEqual({
      version: '3.2.1.5871',
      name: ASSET.name,
      url: ASSET.browser_download_url,
      size: 98_000_000,
      sha256: 'a'.repeat(64),
    });
  });

  it('refuses a release with no build for this computer', async () => {
    await expect(
      latestRelease('linux-core-arm64', {
        fetch: answer({ tag_name: 'v3.2.1.5871', assets: [ASSET] }),
      }),
    ).rejects.toThrow('Prowlarr 3.2.1.5871 has no linux-core-arm64 build');
  });

  it('refuses a file that isn’t on GitHub', async () => {
    await expect(
      latestRelease('osx-core-x64', {
        fetch: answer({
          tag_name: 'v3.2.1.5871',
          assets: [{ ...ASSET, browser_download_url: 'http://github.com/x' }],
        }),
      }),
    ).rejects.toThrow('isn’t on GitHub');
  });

  it('says when GitHub refuses', async () => {
    await expect(
      latestRelease('osx-core-x64', {
        fetch: (async () => new Response('', { status: 403 })) as typeof fetch,
      }),
    ).rejects.toThrow('GitHub answered 403 for Prowlarr’s releases');
  });
});
