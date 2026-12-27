import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Step 4.5: one end-to-end test that plays a real video through the built
// app. The server gets its own download directory, which the workers share
// through the environment (they load this file again) and global teardown
// removes.
process.env.STREAM_E2E_DIR ??= mkdtempSync(join(tmpdir(), 'stream-e2e-'));
const port = Number(process.env.E2E_PORT) || 1235;

export default defineConfig({
  testDir: 'e2e',
  globalTeardown: './e2e/teardown.ts',
  // The server's client tries uTP before TCP, so the local seeder can take
  // about 40 s to connect (Decision #26).
  timeout: 120_000,
  workers: 1,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      testMatch: 'playback.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        // Playwright's Chromium lacks H.264, so the fixture is VP9 and Opus.
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      },
    },
    {
      // The page and the player at phone width: a 320 px wide touch screen.
      name: 'phone',
      testMatch: 'phone.spec.ts',
      use: { ...devices['Galaxy S9+'] },
    },
  ],
  webServer: {
    command: 'npm start',
    url: `http://127.0.0.1:${port}/api/client`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(port),
      // Keeps the server, and so DLNA, off the network.
      HOST: '127.0.0.1',
      MDNS: '0',
      DLNA: '0',
      DOWNLOAD_DIR: process.env.STREAM_E2E_DIR,
      // Random peer ports, so a running copy of the app doesn't clash.
      TORRENT_PORT: '0',
      DHT_PORT: '0',
    },
  },
});
