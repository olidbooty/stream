import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import WebTorrent, { type Torrent } from 'webtorrent';

// The page and the player at phone width (playwright.config.ts's "phone"
// project, a 320 px wide touch screen). PR #48 fixed player controls that
// ran past the video on a phone; this keeps every control inside the video
// and the page from scrolling sideways. Real phones, Safari and screen
// readers are still step 3.10's checks.
const clip = fileURLToPath(new URL('./fixtures/clip.webm', import.meta.url));

let seeder: WebTorrent;
let magnet: string;
let dir: string;

test.beforeAll(async () => {
  seeder = new WebTorrent({
    dht: false,
    tracker: false,
    lsd: false,
    webSeeds: false,
    torrentPort: 0,
  });
  // Its own name, so its info hash differs from playback.spec.ts's clip.
  dir = await mkdtemp(join(tmpdir(), 'stream-e2e-phone-'));
  const file = join(dir, 'phone.webm');
  await copyFile(clip, file);
  const torrent = await new Promise<Torrent>((resolve, reject) => {
    seeder.once('error', reject);
    seeder.seed(file, { announce: [] }, resolve);
  });
  const address = seeder.address();
  if (!address || typeof address !== 'object') {
    throw new Error('the seeder is not listening');
  }
  magnet = `magnet:?xt=urn:btih:${torrent.infoHash}&dn=phone.webm&x.pe=127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => seeder.destroy(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

async function expectNoSidewaysScroll(page: Page) {
  const widths = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(widths.content).toBeLessThanOrEqual(widths.viewport);
}

test('the page and the player fit a phone screen', async ({ page }) => {
  await page.goto('/');
  const help = page.getByRole('dialog');
  if (await help.isVisible()) {
    await help.getByRole('button', { name: 'Close' }).click();
  }
  await page.getByLabel('Magnet link').fill(magnet);
  await page.getByRole('button', { name: 'Add magnet' }).click();
  const play = page
    .locator('.torrent', { hasText: 'phone.webm' })
    .getByRole('link', { name: 'Play' });
  await expect(play).toBeVisible({ timeout: 60_000 });
  await expectNoSidewaysScroll(page);

  await play.click();
  const video = page.locator('video');
  await expect(video).toBeVisible();
  // Paused, so the controls stay up. Wait for the metadata, which gives the
  // video its height and the time its length.
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.readyState),
    )
    .toBeGreaterThanOrEqual(1);
  await expect(
    page.getByRole('button', { name: 'Play', exact: true }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  const box = await video.boundingBox();
  if (!box) throw new Error('the video has no box');
  const controls = await page
    .locator('.player-controls')
    .locator('button, input, [role="slider"], time, output, span')
    .evaluateAll((elements) =>
      elements
        .filter((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            rect.width > 0
          );
        })
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            name:
              element.getAttribute('aria-label') ??
              element.textContent?.trim() ??
              element.tagName,
            left: rect.left,
            right: rect.right,
          };
        }),
    );
  expect(controls.length).toBeGreaterThan(3);
  for (const control of controls) {
    expect(
      control.left,
      `${control.name} starts inside the video`,
    ).toBeGreaterThanOrEqual(Math.floor(box.x));
    expect(
      control.right,
      `${control.name} ends inside the video`,
    ).toBeLessThanOrEqual(Math.ceil(box.x + box.width));
  }
});
