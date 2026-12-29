import { hostname } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.js';
import { type DeviceInfo, deviceName, deviceUuid } from './dlna.js';
import { Indexers } from './indexers.js';
import { internetArchiveSource } from './internet-archive.js';
import { caffeinate, KeepAwake, keepAwakeEnabled } from './keep-awake.js';
import { MdnsResponder, mdnsEnabled } from './mdns.js';
import { mediaDirFrom, scanFolder } from './media-folder.js';
import { lanAddresses, lanInterfaces } from './network.js';
import { POSTERS_DIR, Posters } from './posters.js';
import { PROWLARR_DIR, ProwlarrRunner } from './prowlarr-runner.js';
import { qrCode } from './qr-code.js';
import { SavedTorrents } from './saved-torrents.js';
import { prowlarrSource } from './search.js';
import {
  activeDiskLimit,
  defaultSettings,
  GB,
  SettingsStore,
} from './settings.js';
import { SsdpServer } from './ssdp.js';
import {
  createTorrentClient,
  destroyTorrentClient,
  ensureDownloadDir,
  peerTransports,
  torrentConfig,
} from './torrent-client.js';

// Runs the server. Imported by server/index.ts once it knows whether WebRTC
// can load.
export async function start({ webrtc }: { webrtc: boolean }): Promise<void> {
  const port = Number(process.env.PORT) || 1234;
  // 0.0.0.0 exposes the server to other devices on the LAN; set HOST=127.0.0.1 to keep it local.
  const host = process.env.HOST || '0.0.0.0';
  const config = torrentConfig();
  const dlna = dlnaDevice(host, port);
  const mdnsOn = mdnsEnabled(process.env.MDNS);
  // On a Mac, no idle sleep while someone watches, with KEEP_AWAKE=1
  // (npm run start:keep-alive).
  const keepAwake = keepAwakeEnabled(process.env.KEEP_AWAKE)
    ? new KeepAwake({ block: caffeinate() })
    : undefined;
  await ensureDownloadDir(config.downloadDir);
  // Decision #13: add the torrents from before the last shutdown again.
  const saved = new SavedTorrents(config.downloadDir);
  const restore = await saved.load();
  // Decision #36: settings changed on the page, over DISK_LIMIT_GB.
  const settings = new SettingsStore(config.downloadDir, defaultSettings());
  await settings.load();
  // Step 5.3: the user's own videos, only ever read.
  const mediaDir = await mediaDirFrom(
    process.env.MEDIA_DIR,
    config.downloadDir,
  );
  if (mediaDir) {
    const found = await scanFolder(mediaDir);
    console.log(
      `media folder ${mediaDir}: ${found.length} video and subtitle file${found.length === 1 ? '' : 's'} (read only, rescanned every 30 seconds)`,
    );
  }

  // Step 6.2: the Prowlarr behind search, started while search is on.
  const prowlarr = new ProwlarrRunner({
    dir: join(config.downloadDir, PROWLARR_DIR),
  });

  // Step 6.9: posters for search results, with the TMDB key typed into
  // Settings or TMDB_KEY.
  const posters = new Posters({
    dir: join(config.downloadDir, POSTERS_DIR),
    on: () => settings.get().postersOn,
    envKey: process.env.TMDB_KEY,
  });
  await posters.load();

  const client = createTorrentClient({ ...config, webrtc });

  client.on('listening', () => {
    const address = client.address();
    const peerPort =
      address && typeof address === 'object'
        ? address.port
        : config.torrentPort;
    console.log(`torrent client listening for peers on port ${peerPort}`);
    console.log(`  peers over ${peerTransports(webrtc).join(', ')}`);
    if (config.portMapping) {
      console.log(
        '  asking the router to forward the peer port (PORT_MAPPING=1)',
      );
    } else if (config.torrentPort === 0 || config.dhtPort === 0) {
      console.log(
        '  random peer ports change on every start; set TORRENT_PORT and DHT_PORT to forward them',
      );
    } else {
      console.log(
        `  forward TCP and UDP ${peerPort} and UDP ${config.dhtPort} on your router for more peers`,
      );
    }
    console.log(`  downloads go to ${config.downloadDir}`);
    const diskLimit = activeDiskLimit(settings.get());
    if (diskLimit !== null) {
      console.log(`  limited to ${diskLimit / GB} GB (change it in Settings)`);
    }
  });

  // The client only emits 'error' when it can't continue, e.g. the peer port is
  // taken. addTorrent() keeps per-torrent errors off it.
  client.on('error', (err) => {
    console.error('torrent client failed:', err);
    const { code, port } = err as NodeJS.ErrnoException & { port?: number };
    if (code === 'EADDRINUSE') {
      console.error(
        `Port ${port} is already in use. Set TORRENT_PORT and DHT_PORT to free ports, or 0 for random ones.`,
      );
    }
    process.exit(1);
  });

  if (restore.length > 0) {
    console.log(
      `restoring ${restore.length} torrent${restore.length === 1 ? '' : 's'} from ${saved.dir}`,
    );
  }
  const app = createApp({
    client,
    downloadDir: config.downloadDir,
    saved,
    restore,
    dlna,
    settings,
    mediaDir,
    keepAwake,
    searchSources: [
      prowlarrSource({
        prowlarr: () => prowlarr.client(),
        reason: () => prowlarr.reason(),
      }),
    ],
    prowlarr,
    // Step 6.4: the sites it searches, ticked in Settings.
    indexers: new Indexers({
      dir: prowlarr.dir,
      prowlarr: () => prowlarr.client(),
      reason: () => prowlarr.reason(),
    }),
    archiveSource: internetArchiveSource({
      on: () => settings.get().archiveOn,
    }),
    posters,
  });
  let ssdp: SsdpServer | undefined;
  let mdns: MdnsResponder | undefined;
  const server = app.listen(port, host, () => {
    console.log(`stream listening on http://localhost:${port}`);
    const lan = lanAddresses().filter(
      (address) => host === '0.0.0.0' || address === host,
    );
    for (const address of lan) {
      console.log(`  on your network: http://${address}:${port}`);
    }
    if (keepAwake) {
      console.log(
        '  keeps the Mac from sleeping while someone watches (KEEP_AWAKE=1)',
      );
    }
    // Step 5.2: scan with a phone's camera to open the page.
    if (lan.length > 0) {
      console.log(`  scan to open http://${lan[0]}:${port} on a phone:`);
      console.log(
        qrCode(`http://${lan[0]}:${port}`, {
          colour: process.stdout.isTTY === true,
        }),
      );
    }
    if (lan.length > 0 && mdnsOn) {
      mdns = new MdnsResponder({
        interfaces: () =>
          lanInterfaces().filter(
            (iface) => host === '0.0.0.0' || iface.address === host,
          ),
      });
      void mdns.start().then((name) => {
        if (name) {
          console.log(
            `  by name: http://${name}:${port} (on Macs, iPhones and most Android phones; MDNS=0 turns it off)`,
          );
        }
      });
    }
    if (dlna) {
      const address = server.address();
      const running = new SsdpServer({
        uuid: dlna.uuid,
        port: address && typeof address === 'object' ? address.port : port,
        // HOST set to one LAN address keeps DLNA to that network too.
        interfaces: () =>
          lanInterfaces().filter(
            (iface) => host === '0.0.0.0' || iface.address === host,
          ),
      });
      ssdp = running;
      // The DLNA setting starts and stops announcing, one change at a time.
      let applied: boolean | undefined;
      let changes = Promise.resolve();
      const apply = ({ dlnaOn }: { dlnaOn: boolean }) => {
        changes = changes.then(async () => {
          if (dlnaOn === applied) return;
          applied = dlnaOn;
          if (!dlnaOn) {
            await running.stop();
            console.log('DLNA off (turn it on in Settings)');
          } else if (await running.start()) {
            console.log(
              `  in VLC on a TV: Browse > Local network > ${dlna.name} (turn it off in Settings)`,
            );
          }
        });
      };
      apply(settings.get());
      settings.onChange(apply);
    }
  });

  // The search setting starts and stops Prowlarr.
  let searchApplied: boolean | undefined;
  const applySearch = ({ searchOn }: { searchOn: boolean }) => {
    if (searchOn === searchApplied) return;
    searchApplied = searchOn;
    if (searchOn)
      console.log('search on: starting Prowlarr (turn it off in Settings)');
    void prowlarr.setOn(searchOn);
  };
  applySearch(settings.get());
  settings.onChange(applySearch);

  let shuttingDown = false;

  // Stop announcing to trackers and the DHT before exiting. A second signal exits at once.
  async function shutDown(signal: NodeJS.Signals): Promise<void> {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    server.close();
    server.closeAllConnections();
    keepAwake?.stop();
    try {
      await prowlarr.stop();
      // Tells players on the network the server is gone.
      await ssdp?.stop();
      await mdns?.stop();
      await destroyTorrentClient(client);
      await saved.flush();
      await settings.flush();
      process.exit(0);
    } catch (err) {
      console.error('error destroying torrent client:', err);
      process.exit(1);
    }
  }

  process.on('SIGINT', (signal) => void shutDown(signal));
  process.on('SIGTERM', (signal) => void shutDown(signal));
}

// Step 3.12: the DLNA server, unless HOST keeps the HTTP port off the
// network, where players couldn't reach it anyway. The DLNA setting (DLNA=0
// starts it off) turns it on and off while the server runs.
function dlnaDevice(host: string, port: number): DeviceInfo | undefined {
  if (host !== '0.0.0.0' && !lanAddresses().includes(host)) {
    console.log(`DLNA off: HOST=${host} isn't reachable from the network`);
    return undefined;
  }
  return { uuid: deviceUuid(hostname(), port), name: deviceName(hostname()) };
}
