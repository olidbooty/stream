import { rm } from 'node:fs/promises';

// Removes the server's download directory made in playwright.config.ts.
export default async function teardown(): Promise<void> {
  const dir = process.env.STREAM_E2E_DIR;
  if (dir) await rm(dir, { recursive: true, force: true });
}
