import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import WebTorrent, { type Torrent } from 'webtorrent';

// Step 4.5: add a torrent in the page and check its video plays. The swarm is
// a seeder in this process with the DHT, trackers and LSD off, reached
// through the magnet's x.pe= peer address, so no outside network is needed.
const clip = fileURLToPath(new URL('./fixtures/clip.webm', import.meta.url));

let seeder: WebTorrent;
let magnet: string;

test.beforeAll(async () => {
  seeder = new WebTorrent({
    dht: false,
    tracker: false,
    lsd: false,
    webSeeds: false,
    torrentPort: 0,
  });
  const torrent = await new Promise<Torrent>((resolve, reject) => {
    seeder.once('error', reject);
    seeder.seed(clip, { announce: [] }, resolve);
  });
  const address = seeder.address();
  if (!address || typeof address !== 'object') {
    throw new Error('the seeder is not listening');
  }
  // No tr= trackers, so the test torrent is never announced anywhere.
  magnet = `magnet:?xt=urn:btih:${torrent.infoHash}&dn=clip.webm&x.pe=127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => seeder.destroy(() => resolve()));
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
  await play.click();
  await expect(page).toHaveURL(/#play\//);

  const video = page.locator('video');
  await expect(video).toBeVisible();
  await video.evaluate((element: HTMLVideoElement) => element.play());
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
