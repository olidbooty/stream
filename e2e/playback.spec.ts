import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import WebTorrent, { type Torrent } from 'webtorrent';

// Step 4.5: add a torrent in the page and check its video plays. The swarm is
// a seeder in this process with the DHT, trackers and LSD off, reached
// through the magnet's x.pe= peer address, so no outside network is needed.
const clip = fileURLToPath(new URL('./fixtures/clip.webm', import.meta.url));

let seeder: WebTorrent;
let magnet: string;
// Step 3.15: a two-episode season made of the same clip.
let seasonMagnet: string;
let seasonDir: string;

function seed(input: string): Promise<Torrent> {
  return new Promise<Torrent>((resolve, reject) => {
    seeder.once('error', reject);
    seeder.seed(input, { announce: [] }, resolve);
  });
}

test.beforeAll(async () => {
  seeder = new WebTorrent({
    dht: false,
    tracker: false,
    lsd: false,
    webSeeds: false,
    torrentPort: 0,
  });
  const torrent = await seed(clip);
  seasonDir = await mkdtemp(join(tmpdir(), 'stream-e2e-'));
  // A folder, so the torrent is named after it.
  const folder = join(seasonDir, 'Show S01');
  await mkdir(folder);
  for (const name of ['Show S01E01.webm', 'Show S01E02.webm']) {
    await copyFile(clip, join(folder, name));
  }
  const season = await seed(folder);
  const address = seeder.address();
  if (!address || typeof address !== 'object') {
    throw new Error('the seeder is not listening');
  }
  // No tr= trackers, so the test torrents are never announced anywhere.
  const peer = `x.pe=127.0.0.1:${address.port}`;
  magnet = `magnet:?xt=urn:btih:${torrent.infoHash}&dn=clip.webm&${peer}`;
  seasonMagnet = `magnet:?xt=urn:btih:${season.infoHash}&dn=Show%20S01&${peer}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => seeder.destroy(() => resolve()));
  await rm(seasonDir, { recursive: true, force: true });
});

test('plays a video added by magnet link', async ({ page }) => {
  await page.goto('/');
  // The Help guide opens on a first visit.
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  await page.getByLabel('Magnet link').fill(magnet);
  await page.getByRole('button', { name: 'Add magnet' }).click();
  await expect(page.getByText('Added clip.webm')).toBeVisible();

  // Play shows once the server has the metadata from the seeder.
  const play = page
    .locator('.torrent', { hasText: 'clip.webm' })
    .getByRole('link', { name: 'Play' });
  await expect(play).toBeVisible({ timeout: 60_000 });
  // Step 4.6: the row says what is in the video, read from its header
  // through the real client.
  const row = page.locator('.torrent', { hasText: 'clip.webm' });
  await expect(row.locator('.torrent__fact').first()).toHaveText(
    '180p · VP9 · 6 s',
  );
  await expect(row).toContainText('Audio: Opus mono');
  await expect(row.locator('.torrent__warning')).toHaveCount(0);
  await play.click();
  await expect(page).toHaveURL(/#play\//);

  const video = page.locator('video');
  await expect(video).toBeVisible();
  // Step 3.6: the player's own Play button.
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  // Step 3.7: the speed menu.
  await page.getByRole('button', { name: 'Speed' }).click();
  await page.getByRole('menuitemradio', { name: '1.5×' }).click();
  expect(
    await video.evaluate((element: HTMLVideoElement) => element.playbackRate),
  ).toBe(1.5);
  // Played past the first second, with a picture: the bytes came from the
  // seeder through the server's range streaming.
  await expect
    .poll(
      () => video.evaluate((element: HTMLVideoElement) => element.currentTime),
      {
        timeout: 90_000,
      },
    )
    .toBeGreaterThan(1);
  expect(
    await video.evaluate((element: HTMLVideoElement) => ({
      paused: element.paused,
      error: element.error?.code ?? null,
      width: element.videoWidth,
    })),
  ).toEqual({ paused: false, error: null, width: 320 });
});

test('plays the next episode when one ends', async ({ page }) => {
  await page.goto('/');
  const help = page.getByRole('dialog');
  if (await help.isVisible()) {
    await help.getByRole('button', { name: 'Close' }).click();
  }

  await page.getByLabel('Magnet link').fill(seasonMagnet);
  await page.getByRole('button', { name: 'Add magnet' }).click();
  const play = page
    .locator('.torrent', { hasText: 'Show S01' })
    .getByRole('link', { name: 'Play' });
  await expect(play).toBeVisible({ timeout: 60_000 });
  await play.click();
  await expect(
    page.getByRole('heading', { name: 'Show S01E01' }),
  ).toBeVisible();

  const video = page.locator('video');
  // The page has been clicked, as it would be by someone watching. Start
  // near the end so it ends quickly.
  await video.evaluate(async (element: HTMLVideoElement) => {
    await element.play();
    element.currentTime = 4.5;
  });
  // Step 3.6: full screen is the whole player, so the countdown shows in it
  // and the next episode opens in it too.
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement?.className))
    .toBe('player');
  await expect(page.getByText('Next: Show S01E02')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByRole('link', { name: 'Play now' })).toBeVisible();

  // The countdown runs out, and the next episode opens and plays by itself,
  // still full screen. Its heading is hidden there, so read its label.
  await expect(
    page.getByRole('region', { name: 'Playing Show S01E02' }),
  ).toBeAttached({ timeout: 20_000 });
  expect(await page.evaluate(() => document.fullscreenElement?.className)).toBe(
    'player',
  );
  await expect
    .poll(
      () => video.evaluate((element: HTMLVideoElement) => element.currentTime),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(1);
});
