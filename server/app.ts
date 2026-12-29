import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express } from 'express';
import type WebTorrent from 'webtorrent';
import { CodecProbe } from './codec-probe.js';
import { DiskLimit } from './disk-limit.js';
import { type DeviceInfo, dlnaRouter } from './dlna.js';
import type { Indexers } from './indexers.js';
import { type KeepAwake, keepAwakeMiddleware } from './keep-awake.js';
import { leftoversRouter } from './leftovers.js';
import { MediaFolder, mediaRouter } from './media-folder.js';
import { POSTERS_DIR, Posters } from './posters.js';
import { postersRouter } from './posters-api.js';
import { prowlarrRouter } from './prowlarr-api.js';
import type { ProwlarrRunner } from './prowlarr-runner.js';
import type { SavedTorrent, SavedTorrents } from './saved-torrents.js';
import { prowlarrSource, SearchResults, type SearchSource } from './search.js';
import { searchRouter } from './search-api.js';
import { activeDiskLimit, SettingsStore } from './settings.js';
import { settingsRouter } from './settings-api.js';
import { Inspector } from './torrent-inspect.js';
import { torrentsRouter } from './torrents-api.js';
import { tvRouter } from './tv-playlist.js';

export const DEFAULT_STATIC_DIR = fileURLToPath(
  new URL('../public', import.meta.url),
);

export interface AppOptions {
  // Passed in rather than created here, so tests can hand in FakeWebTorrent.
  client: WebTorrent;
  // Where added torrents store their files (DOWNLOAD_DIR).
  downloadDir: string;
  staticDir?: string;
  // Decision #13: saves torrents across restarts, and those to add again now.
  saved?: SavedTorrents;
  restore?: readonly SavedTorrent[];
  // The machine's LAN addresses, for the TV playlist; tests pass their own.
  lanAddresses?: () => string[];
  // Step 3.12: the DLNA server's name and UDN, or none when HOST keeps the
  // server off the network. The DLNA setting turns it on and off.
  dlna?: DeviceInfo;
  // Decision #36: the user's settings, loaded at startup. Without it they
  // start as defaults and are saved in downloadDir.
  settings?: SettingsStore;
  // Step 4.2c: ffprobe for the Roku marks. One is made unless a test passes
  // its own; without ffprobe installed it does nothing.
  probe?: CodecProbe;
  // Step 5.3: a folder of the user's own videos (MEDIA_DIR), only ever read.
  mediaDir?: string;
  // Keeps the computer awake while a stream is being watched (macOS only).
  keepAwake?: KeepAwake;
  // Step 6.1: where GET /api/search looks. start.ts passes the Prowlarr it
  // runs (step 6.2); without it, Prowlarr is the only source and always off.
  searchSources?: readonly SearchSource[];
  // Step 6.2: the Prowlarr stream runs for search, for GET /api/prowlarr,
  // and 6.4's Remove button.
  prowlarr?: Pick<ProwlarrRunner, 'status' | 'remove'>;
  // Step 6.4: the sites Prowlarr searches, ticked in Settings.
  indexers?: Indexers;
  // Step 6.1a: the Internet Archive, asked beside those. Left out in tests,
  // so they never reach archive.org.
  archiveSource?: SearchSource;
  // Step 6.9: posters for the Search page. Made in downloadDir unless a
  // test passes its own; it only reaches TMDB or TVmaze when asked.
  posters?: Posters;
}

// Build the Express app without binding a port, so tests can drive it with supertest.
export function createApp({
  client,
  downloadDir,
  staticDir = DEFAULT_STATIC_DIR,
  saved,
  restore,
  lanAddresses,
  dlna,
  settings = new SettingsStore(downloadDir),
  probe = new CodecProbe(),
  mediaDir,
  keepAwake,
  searchSources = [prowlarrSource({ prowlarr: () => null })],
  prowlarr,
  indexers,
  archiveSource,
  posters = new Posters({
    dir: join(downloadDir, POSTERS_DIR),
    on: () => settings.get().postersOn,
  }),
}: AppOptions): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.static(staticDir));
  if (keepAwake) app.use(keepAwakeMiddleware(keepAwake));

  // Whether the torrent client is up and which peer port to forward (see 2.6).
  app.get('/api/client', (_req, res) => {
    const address = client.address();
    res.json({
      listening: address !== null,
      peerPort: address && typeof address === 'object' ? address.port : null,
      torrents: client.torrents.length,
      downloadSpeed: client.downloadSpeed,
      uploadSpeed: client.uploadSpeed,
    });
  });

  const disk = new DiskLimit({
    client,
    limit: () => activeDiskLimit(settings.get()),
  });
  const torrents = torrentsRouter({
    client,
    downloadDir,
    saved,
    restore,
    disk,
    probe,
    inspector: new Inspector({ probe }),
  });
  app.use('/api/torrents', torrents);
  // Decision #46: a result is added by its id, through the same checks.
  app.use(
    searchRouter({
      sources: archiveSource
        ? [...searchSources, archiveSource]
        : searchSources,
      results: new SearchResults(),
      add: torrents.add,
      added: torrents.has,
    }),
  );
  // Whether Prowlarr is installing, running or failed, and the sites it
  // searches. Never its key.
  app.use(prowlarrRouter({ prowlarr, indexers, settings }));
  app.use(postersRouter({ posters }));
  app.use(settingsRouter({ settings, disk }));
  app.use(leftoversRouter({ client, downloadDir }));
  const media = mediaDir ? new MediaFolder(mediaDir, { probe }) : undefined;
  app.use(mediaRouter(media));

  // Step 3.11: /tv.m3u for VLC on a TV, and /api/tv with its address.
  // Step 3.12: VLC's Browse > Local network lists each torrent as a folder,
  // while the DLNA setting is on.
  const dlnaOn = () => settings.get().dlnaOn;
  app.use(
    tvRouter({ client, lanAddresses, dlnaName: dlna?.name, dlnaOn, media }),
  );
  if (dlna) {
    app.use(
      dlnaRouter({
        client,
        device: dlna,
        enabled: dlnaOn,
        lanAddresses,
        probe,
        media,
      }),
    );
  }

  app.use((_req, res) => {
    res.status(404).type('text/plain').send('Not Found');
  });

  return app;
}
