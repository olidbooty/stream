# stream

Stream video from torrents to any browser on your network. A WebTorrent client
in the Node server joins BitTorrent (TCP, uTP, DHT) and WebRTC swarms and
streams files to the page over HTTP.

## Requirements

Node.js 24 LTS or newer (see `.nvmrc`).

## Getting started

```sh
npm install
npm start       # build client/ into public/, then serve it on http://localhost:1234
npm run start:keep-alive  # the same, and a Mac stays awake while someone watches
```

`npm start` runs `npm run build` first (the `prestart` script), so the server
never serves a stale or missing `public/`.

The server binds to `0.0.0.0`, so other devices on your network can open the
LAN URLs it prints at startup. Set `HOST=127.0.0.1` to keep it local, or
`PORT` to change the port.

It also answers to a name: open `http://stream.local:1234` on a Mac, iPhone,
iPad or most Android phones (Android 12 and later) on the same network,
instead of typing the IP address. If another device already uses that name,
it takes `stream-2.local` and says so at startup. Below the LAN URLs, the
terminal prints a QR code of the first one, which a phone's camera opens.
`.local` names don't work in every app (VLC on a Fire Stick, for one); the IP
address and the QR code always do. On Android, if the browser says it can't connect to either, allow it
**Nearby devices** (Settings > Apps > the browser > Permissions); without
it, the browser can't reach devices on the local network. On a Mac, the app the server runs in needs
**Local Network** access for the name to work, as for DLNA below.

`npm start` also starts the WebTorrent client, which finds peers through
the DHT, trackers and local service discovery (LSD), and connects to them
over TCP, uTP and WebRTC. It is configured with environment variables:

| Variable       | Default       | What it sets |
| -------------- | ------------- | ------------ |
| `PORT`         | `1234`        | HTTP port for the app |
| `HOST`         | `0.0.0.0`     | HTTP bind address. The peer ports always listen on all interfaces |
| `DOWNLOAD_DIR` | `./downloads` | Where torrent files are stored (gitignored). Created at startup if missing; must be writable. Removing a torrent deletes its files. The torrent list is saved in `DOWNLOAD_DIR/.torrents` and restored on the next start |
| `TORRENT_PORT` | `6881`        | TCP and UDP (uTP) port for incoming peers. `0` picks a random port on each start |
| `DHT_PORT`     | `6882`        | UDP port for the DHT. `0` picks a random port |
| `PORT_MAPPING` | `0`           | `1` lets the client ask your router to forward the peer port (UPnP and NAT-PMP) |
| `DLNA`         | `1`           | `0` starts with the DLNA server off (it lists the torrents in VLC's Local network over UDP `1900`). Only used until the switch under Settings is changed, which then wins. Not available when `HOST` is `127.0.0.1` |
| `MDNS`         | `1`           | `0` stops the server answering to `stream.local` (mDNS on UDP `5353`). Not available when `HOST` is `127.0.0.1` |
| `KEEP_AWAKE`   | `0`           | `1` (what `npm run start:keep-alive` sets) keeps a Mac from going to sleep while someone is watching, and for 10 minutes after the last bytes were sent (the display can still sleep). Does nothing on Linux, Windows or in Docker |
| `DISK_LIMIT_GB` | none         | Starting disk limit for the torrents, in decimal GB (`50`, `1.5`). Only used until a limit is saved under Settings on the page, which then wins |
| `SEARCH`       | `0`           | `1` starts with search on (step 6.2): stream downloads Prowlarr from its GitHub releases into `DOWNLOAD_DIR/.prowlarr` (about 100 MB, once) and runs it on `127.0.0.1`. Only used until `searchOn` is saved under Settings, which then wins. Needs a Mac or Linux on x64 or arm64 |
| `TMDB_KEY`     | none          | A TMDB key for film posters on the Search page (step 6.9): an API Read Access Token or a v3 API key, free from [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api). A key saved under Settings wins. Without either, only shows get posters, from TVmaze |
| `MEDIA_DIR`    | none          | A folder of your own videos to stream next to the torrents, on the page, in `/tv.m3u` and over DLNA (step 5.3). Only ever read, never changed or deleted. Rescanned at most every 30 seconds, so new files show up within that. Off when unset, when it isn't a readable folder, or when it is inside `DOWNLOAD_DIR` or contains it (the startup log says why). Hidden files and symbolic links are skipped |

The startup log shows the peer port, which kinds of peers the client can use
and where downloads go. `GET /api/client` also returns the peer port.
`Ctrl+C` destroys the client cleanly so it stops announcing to the swarm. If
another program already uses one of the ports, the server says which and
exits; pick other ports, or `0`.

### Port forwarding

The client finds peers without any router setup, but peers can only connect
to it if its ports are reachable, and many swarms have more peers that wait
for incoming connections than ones that accept them. For the most peers,
forward these on your router to the machine running the server:

- `TORRENT_PORT` (default `6881`), **TCP and UDP**
- `DHT_PORT` (default `6882`), **UDP**

Never forward the HTTP port (`PORT`): the app has no authentication.

Instead of forwarding by hand you can set `PORT_MAPPING=1`, and the client
asks the router to forward the peer port with UPnP or NAT-PMP if the router
allows it. It is off by default so the server never changes your router's
settings without you asking (Decision #7).

### Native modules

uTP and WebRTC use native modules, `utp-native` and `node-datachannel`. npm
installs prebuilt binaries for Linux x64, macOS and Windows; `node-datachannel`
downloads its binary during `npm install`, so that needs network access. On
other platforms, such as a Raspberry Pi (Linux on ARM), npm builds them from
source, which needs a C++ toolchain and CMake:

```sh
sudo apt install build-essential cmake python3
npm install
```

If either still fails to load, the server runs without it rather than
stopping: without `utp-native` it connects over TCP only, and without
`node-datachannel` it has no WebRTC peers. The startup log says which, for
example `peers over TCP, DHT, LSD, trackers`.

For frontend work, `npm run dev` starts the Vite dev server with hot reload.
It forwards `/api` to the Express server on `PORT` (default `1234`), so run
`npm start` in another terminal.

### Component gallery

`client/gallery/` is a page that shows every UI component in each of its
states, drawn from sample data with no server, with a switch to force light or
dark. In development open `http://localhost:5173/gallery/` from `npm run dev`.
`npm run build:gallery` builds it on its own into `dist-gallery/`.

On every push to `main`, `.github/workflows/gallery.yml` runs lint, typecheck
and the tests, then publishes the gallery to GitHub Pages at
<https://olidbooty.github.io/stream/>. This needs Pages turned on once:
Settings > Pages > Source: GitHub Actions.

## Running with Docker

To keep the server on for the TV, run it on an always-on Linux box, such as
a Raspberry Pi or a NAS, with Docker and the Compose plugin. Clone the
repository there and run:

```sh
docker compose up -d --build
```

This builds the image on the box, for whatever it runs on (`amd64`, or
`arm64` on a 64-bit Raspberry Pi OS). The first build on a Pi takes a while,
because `utp-native` has no prebuilt binary for ARM and is compiled; later
builds reuse Docker's cache unless the dependencies change. No image is
published yet (Decision #39).

Then open `http://<the box's address>:1234` from any device on the network.
`docker compose logs` shows the startup log with the LAN addresses and the
DLNA name. To update, `git pull` and run `docker compose up -d --build` again.

What `compose.yaml` sets up (Decision #39):

- **Host networking.** The container uses the box's own network, so the DLNA
  server (UDP `1900` multicast), `stream.local` (mDNS, UDP `5353`) and local
  peer discovery reach the LAN, and
  the startup log prints the box's real addresses. This only works on Linux.
- **A volume for downloads.** `DOWNLOAD_DIR` is `/downloads`, kept in the
  `downloads` volume with the saved torrent list and the settings, so a new
  image or a restart keeps the torrents. To use a folder on the box, replace
  `downloads:/downloads` with, for example, `./downloads:/downloads`, after
  creating the folder and giving it to the image's user:
  `mkdir downloads && sudo chown 1000:1000 downloads`.
- **Always on.** `restart: unless-stopped` starts it again after a crash or a
  reboot. The image's health check calls `GET /api/client` every 30 seconds,
  so `docker compose ps` shows `healthy`.
- **The same variables as above** in its `environment`. Port forwarding on
  the router is as in [Port forwarding](#port-forwarding), to the box.
- **Your own videos, optionally.** Uncomment `MEDIA_DIR: /media` and the
  `/media` volume line, and change its left side to the folder on the box,
  for example `/mnt/films:/media:ro`. `:ro` mounts it read-only, so the
  container can't change it even by mistake; the image's user (uid 1000)
  only needs to be able to read it.

- **Search.** The Internet Archive works as on any computer, but leave
  **Search torrent sites** off for now: running Prowlarr inside the
  container is step 6.7 and untested, and the slim image may lack
  libraries it needs.

`docker compose down` stops it cleanly (the client stops announcing first)
and keeps the volume; `docker compose down -v` also deletes the downloads.

On macOS or Windows, Docker Desktop has no host networking by default, so use
`compose.bridge.yaml` (`docker compose -f compose.bridge.yaml up -d --build`). It
publishes the HTTP and peer ports instead. Multicast doesn't reach the
container there, so VLC won't find the DLNA server, `stream.local` doesn't
resolve and local peers aren't discovered (the file sets `DLNA=0` and
`MDNS=0`): use the `/tv.m3u` playlist on the TV, and open the page on the
computer's LAN address rather than `localhost`, since the playlist address
follows the page's. The startup log shows the container's address, not the
computer's.

## Using the app

Open the server's URL in a browser on any device on your network. **Help**
in the header (or the `?` key) opens a short guide to the page; it opens by
itself the first time a browser visits. Paste a
magnet link or pick a `.torrent` file to add a torrent. The list below
updates live with each torrent's state, progress, size, peers and speeds;
expand a torrent to see its files, with the one the player will pick marked
as the main file. Only that video and its subtitles download, so a torrent's
size reads like `1.4 GB of 2.1 GB selected` when it has extras, and the files
being downloaded are marked. **Play** opens the main video in the page, and
each video in the file list has its own Play. Subtitles that match the
video's name (`Film.srt`, `Film.en.srt`) are in the player's captions menu.
If the server has a media folder (`MEDIA_DIR`), its videos are listed under
**Media folder**, below the torrents, each with **Play**; they are on the TV
too, in the playlist and as a **Media folder** in VLC's Local network.
The player has its own address (`#play/...`), so Back returns to the list
and the link opens the same video on another device. **Remove** asks first,
because it deletes the downloaded files, and a failed torrent has **Retry**,
which adds it again.

### Finding torrents with Search

**Search** in the header (or `#search`) looks for torrents from one page
(milestone M7, Decision #44): one query goes to every source at once and the
results come back in one list, with **Add** on each. It is built for a
phone, since the TV has no keyboard; the TV plays what was added as usual.

There are two kinds of source, both set up in the **Search** section at the
top of the Settings page:

- **Torrent sites, through Prowlarr.** Tick **Search torrent sites (runs
  Prowlarr)**. The first time, stream downloads
  [Prowlarr](https://github.com/Prowlarr/Prowlarr), a program that knows how
  to search hundreds of torrent sites, from its GitHub releases into
  `DOWNLOAD_DIR/.prowlarr` (about 100 MB, checked against GitHub's sha256)
  and runs it out of sight on `127.0.0.1`. Settings shows the download and
  then "Prowlarr is running", about a minute in all. You never open
  Prowlarr yourself: stream starts and stops it with the server, restarts
  it if it crashes, and updates it at most once a week. Then press
  **Choose sites** under **Sites to search** and tick sites in the list it
  opens (the whole screen on a phone, a pop-up on a computer; **Find a
  site** filters it, **Done** closes it). Only public sites that need no
  login are offered. Prowlarr tests a site as it is ticked and shows its
  answer; a site behind Cloudflare is greyed as not supported. Settings
  itself lists only the ticked sites, which can be unticked there too, and
  **Test ticked sites again** re-tests them all.
  Until a site is ticked, only the Internet Archive is searched.
- **The Internet Archive.** **Search the Internet Archive** (on by
  default) searches archive.org for old films and TV that are free to
  share. stream asks archive.org itself, so it works without Prowlarr and
  on any computer.

On the Search page, type a film or show and pick **Any**, **Film** or
**TV**; TV adds optional **Season** and **Episode** boxes. Results are
grouped by film or show (step 6.9): its poster, clean title, year and how
many versions, then the versions underneath, three at first with **more
versions** for the rest. A name stream can't read as a film or show (a
Linux image, say) is a tile of its own. Versions come best
seeded first, 30 films or shows at a time, as small tiles: the full name, size, seeds, age and
the site it came from, and tags from the name such as `1080p` or **Not for
Roku** (the same guess as in [Marking files for a
Roku](ARCHITECTURE.md#marking-files-for-a-roku)). **…** shows the seeder and
leecher counts, the date, the source and the Roku reasons. A result with no
seeders is greyed, as it probably won't download; Internet Archive results
say **Web seeded** instead, since they download from archive.org's own
servers. A torrent already in the list says **In your list**. **Add** adds it
like a magnet link (the disk limit and saving for a restart apply) and goes
back to the list, where it shows what is inside within seconds. If a site
fails or takes over 15 seconds, a line above the results says so and the
other results still show. While no source can search, the page says why
("Search is off. Turn it on in Settings", "Search is starting, about a
minute") with a **Settings** button.

**Posters**, under Search in Settings, has **Show posters in search
results** (on by default) and the TMDB key. Shows get posters from
[TVmaze](https://www.tvmaze.com), which needs no key. Film posters need a
free key from TMDB: sign in at
[themoviedb.org/settings/api](https://www.themoviedb.org/settings/api), ask
for a Developer key for personal use, copy the **API Read Access Token** and
paste it into **TMDB key** (or start the server with `TMDB_KEY=...`). stream
checks it with TMDB, keeps it in `DOWNLOAD_DIR/.posters/tmdb-key`, readable
only by you, and never sends it back to the page. With a key, TMDB answers
for films and shows. To find a poster, stream sends only the cleaned title
and year (for example `Blade Runner 2049`, `2017`), never the release name;
answers and images are kept in `DOWNLOAD_DIR/.posters` (found for 30 days,
not found for a day) and the images are served by stream, so your browser
never contacts TMDB or TVmaze. Search works the same with posters off or
when neither answers. This product uses the TMDB API but is not endorsed or
certified by TMDB.

**Remove Prowlarr**, at the end of the Search section, turns search off and
deletes `DOWNLOAD_DIR/.prowlarr` with the sites you ticked; turning search on
again downloads it again. Prowlarr has builds for macOS and Linux on x64 and
arm64; on Windows or a 32-bit machine, Settings says so and only the
Internet Archive is searched. Search in the Docker image is not done yet
(step 6.7), so in Docker leave **Search torrent sites** off and use the
Internet Archive. Prowlarr is GPL-3.0 and runs as a separate program; none
of its code is in stream.

Which sites you tick and what you add from them is up to you. Only add what
you have the right to download where you live.

### Watching on a TV with VLC

The server is also a DLNA media server, which VLC on a TV (a Fire Stick,
Android TV, or VLC on any computer) finds by itself. In VLC, open
**Browse**, then **Local network**, then **stream on** followed by the
computer's name (**Watch on TV** on the Settings page, the link in the header,
shows the exact name). Each torrent is a folder of its videos, samples left out, and a
video's matching subtitles are in VLC's subtitles menu (VLC doesn't turn them
on by itself). Opening a video downloads it and resumes its torrent, like
Play in the page. The TV must be on the same network as the computer. The
switch under the description turns it off and on at once (players are told
when it goes), and is saved with the other settings; it is also
`{"dlnaOn": false}` at `/api/settings`.

It should be listed within a few seconds of opening **Local network**. If it
isn't, the server's terminal says why: `DLNA: answering a search from <TV's
address>` means the TV's search arrived and was answered; no such line means
the search never reached the computer (a firewall, or a router or mesh that
drops multicast); `DLNA: can't send ...` on a Mac means the app the server runs
in (Terminal, iTerm, VS Code) needs **Local Network** access under System
Settings > Privacy & Security; then start the server again in a new terminal
window, because a window that was already open can keep the block.

If the server still isn't listed (some routers block the multicast it uses),
**Watch on TV** also shows a playlist address like
`http://192.168.1.20:1234/tv.m3u`. In VLC choose **Stream** (**Network
Stream** in some versions), enter that address and save it as a favourite.
It is a playlist of every video in the list, by name, so after that you only
pick from it. VLC fetches it again each time, so new torrents show up, and it
plays formats browsers often can't (MKV, HEVC, AC-3). Seeking works, and
opening a video downloads it and resumes its torrent. Subtitles aren't
included: VLC can't load them from a playlist. The address uses the
computer's LAN address even when the page is open on `localhost`; if it
lists several, try the next one when the TV can't connect.

Started with `npm run start:keep-alive` instead of `npm start`, the server
keeps a Mac from going to sleep while a video is playing, in the page, in
VLC or over DLNA, and lets it sleep again 10 minutes after playback stops or
is paused. The screen can still turn off. It can't
help once the Mac is asleep (a TV can't find or start a video until it is
woken), and a MacBook still sleeps when its lid is closed, so leave it open.

If the page loses its live connection, a red message above the list says so
and the list is dimmed until updates resume. The page reconnects by itself.

## API

The page uses this API, and scripts can too:

| Request | What it does |
| ------- | ------------ |
| `GET /api/torrents` | List torrents: info hash, name, magnet link, `hasMetadata`, `ready`, total `length`, `selectedLength` (bytes being downloaded), `progress` (over the selected files), the `mainFile` to play, peers, speeds, `state`, `errorMessage`, and `inspection` (step 4.6, `null` until the metadata arrives): `warnings` from the file list as `{kind, level, message}`, `mainVideos`, and `video`, the main video's header as `{index, check, duration, tracks}` with `check` one of `checking`, `done`, `unknown` or `unsupported` |
| `GET /api/torrents/events` | The same list as a [server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events) stream of `torrents` events: sent at once, then whenever it changes, at most once a second. At most 32 streams are open at once; above that it answers `503` with `Retry-After: 10` |
| `GET /api/torrents/:infoHash` | One torrent, plus its `files` (index, name, path, length, `selected`, `media`, `sample`, and for a video its matching `subtitles` as `{index, language}`) and the `videos` to list. While a magnet link's metadata is still coming from peers, `hasMetadata` is `false` and `files`, `length`, `mainFile` and `videos` are `null`. For a failed torrent `files`, `mainFile` and `videos` are `null` |
| `POST /api/torrents` with JSON `{"magnet": "magnet:?xt=urn:btih:..."}` | Add a magnet link. `201` with the torrent, `400` if it isn't a BitTorrent magnet, `409` if it's already added |
| `POST /api/torrents` with a `.torrent` file as the body, `Content-Type: application/x-bittorrent` | Add a torrent file, up to 10 MiB (`413` above that) |
| `GET /api/torrents/:infoHash/files/:index/stream` | The file's bytes, for `<video src>`. Honours `Range` (`206` with `Content-Range`, `416` past the end), so playback and seeking start before the download finishes. `409` while the metadata is pending or for a failed torrent, `404` for an unknown file. Video, audio and `.vtt` files are served inline; anything else as a download (`application/octet-stream`) |
| `GET /api/torrents/:infoHash/files/:index/stream?play` | The same, and for a video also what Play does: selects it so the rest downloads in the background, and resumes a paused torrent. Used by the TV playlist |
| `POST /api/torrents/:infoHash/files/:index/select` | Start downloading another video and its subtitles, keeping what was already selected. `204`, `400` if the file isn't a video, `409` while the metadata is pending or for a failed torrent, `404` for an unknown file |
| `GET /api/torrents/:infoHash/files/:index/subtitles.vtt` | A `.srt` or `.vtt` file as WebVTT for a `<track>`: `.srt` is converted, both are decoded as UTF-8 or else Windows-1252. `400` for any other file, `413` above 2 MiB, and the same `404`/`409` as the stream route |
| `POST /api/torrents/:infoHash/pause` | Stop downloading and uploading, keeping the data: disconnects its peers and accepts no new ones. `204` (also if already paused), `409` for a failed torrent, `404` if it isn't there |
| `POST /api/torrents/:infoHash/resume` | Start a paused torrent again: reconnects the peers it had and looks for more. Same answers as pause |
| `DELETE /api/torrents/:infoHash` | Remove a torrent and delete its files, or clear a failed one. `204`, or `404` if it isn't there |
| `GET /api/media` | The media folder (step 5.3): `{"on": true, "videos": [...]}`, each video with `id`, `name`, `path` (relative to `MEDIA_DIR`), `length`, `media`, `sample`, `episode`, `title`, its `subtitles` as `{id, language}` and `roku`. `{"on": false, "videos": []}` without `MEDIA_DIR` |
| `GET /api/media/files/:id/stream` | A media folder file's bytes, with `Range` like a torrent's. `404` for an unknown id or a file that has gone |
| `GET /api/media/files/:id/subtitles.vtt` | A media folder `.srt` or `.vtt` file as WebVTT, like a torrent's. `400` for any other file |
| `GET /api/search?q=...` | Search for torrents (step 6.1, Decision #44): `q` (up to 200 characters), `kind` `any` (default), `film` or `tv`, and for `tv` optional `season` and `episode`. Answers `{"results": [...], "errors": [...]}`, best seeded first, each result with `id`, `title`, `size`, `seeders`, `leechers`, `webSeeded` (an Internet Archive result, whose `seeders` is `null`), `published`, `source` (`Prowlarr` or `Internet Archive`), `indexer` (the site, for Prowlarr), `infoHash`, `added` (already in the list), `roku` (what a Roku probably can't play, guessed from the title) and `work` (step 6.9: the film or show the name is a version of, as `{kind, title, year, season, episode, key, titleKey}` with `kind` `film` or `show`, or `null`). A torrent found by several indexers is listed once. `errors` holds `{source, error}` for each source that failed or took over 15 seconds. `503` with `error` when no source can search, e.g. "Search is off. Turn it on in Settings" or "Search is starting, about a minute" |
| `GET /api/prowlarr` | How the Prowlarr behind search is doing (step 6.2): `state` (`off`, `unsupported`, `installing`, `updating`, `starting`, `running` or `failed`), its `version`, download `progress` as `{received, total}` bytes while installing or updating, and `error` when it failed. Never its API key |
| `GET /api/prowlarr/indexers` | The sites Settings offers (step 6.4): `{"available", "reason", "indexers": [...]}`, each with `name`, `title`, `description`, `language`, `on` (ticked), `busy`, `supported` (`false` behind Cloudflare) and `check`, the last test as `{ok, message, at}`. `available` is `false`, with `reason`, while Prowlarr isn't running |
| `PUT /api/prowlarr/indexers/:name` with JSON `{"on": true}` | Tick a site (Prowlarr tests it first, so this can take up to 110 seconds) or untick it with `false`. Answers the site's row: a site Prowlarr refused stays unticked, with the reason in `check.message`. `404` for a name Prowlarr doesn't offer, `502` when Prowlarr itself fails, `504` when it doesn't answer in time, `503` while it isn't running |
| `POST /api/prowlarr/indexers/check` | Test every ticked site again, and answer the list |
| `DELETE /api/prowlarr` | Remove Prowlarr: turns search off and deletes `DOWNLOAD_DIR/.prowlarr`. Answers its state |
| `POST /api/search/add` | Add a result by its `id` from the last 30 minutes, as JSON `{"id": "..."}`. Answers as `POST /api/torrents` does (`201`, `409`, `507`), plus `404` for an id it doesn't know or has forgotten and `502` when the source couldn't give the torrent. The page never sends a link (Decision #46) |
| `GET /api/search/poster?kind=film&title=...&year=...` | A film's or show's poster (step 6.9, Decision #50): `kind` `film` or `show`, `title` (up to 200 characters), optional `year`. Answers `{"poster": {title, year, image, from} or null, "reason", "off"}`: `image` is stream's own `/api/posters/images/...` address (or `null`), `from` is `TMDB` or `TVmaze`, `reason` says why there is none (a film with no TMDB key, the database not answering), `off` is `true` while posters are off |
| `GET /api/posters/images/:id` | A poster image an answer above gave, fetched once from TMDB or TVmaze and kept in `DOWNLOAD_DIR/.posters/images`. `404` for any other id |
| `GET /api/posters` | `{"on", "key", "credit"}`: whether posters are on, where the TMDB key came from (`saved`, `env` for `TMDB_KEY`, or `null`) and TMDB's credit line. Never the key |
| `PUT /api/posters/key` with JSON `{"key": "..."}` | Check a TMDB key (an API Read Access Token or a v3 API key) with TMDB and save it. `400` when it doesn't look like one or TMDB refuses it, `502` when TMDB can't be reached. Answers like `GET /api/posters` |
| `DELETE /api/posters/key` | Forget the saved key (`TMDB_KEY`, if set, applies again) |
| `GET /api/client` | Whether the torrent client is listening, its peer port and total speeds |
| `GET /tv.m3u` | An M3U playlist for VLC: every video of every torrent with a file list, then the media folder's, samples left out, each with an absolute `...stream?play` URL. Named after the torrent, or after the file when a torrent has several videos. URLs use the host the playlist was fetched on, or the LAN address when that is `localhost`. `Cache-Control: no-store` |
| `GET /api/tv` | `{"playlistUrls": [...], "dlnaName": "...", "dlnaOn": true}`: the playlist's address as another device would use it, one per LAN address (or the page's own host when it isn't `localhost`), empty with no network; the DLNA server's name, or `null` when `HOST` keeps it off the network; and whether the DLNA setting has it on |
| `GET /dlna/device.xml` | The DLNA (UPnP MediaServer) device description that SSDP points players to. With `/dlna/ContentDirectory.xml`, `/dlna/ConnectionManager.xml` and SOAP control at `POST /dlna/control/...`; see [ARCHITECTURE.md](ARCHITECTURE.md#browsing-in-vlc-dlna) |

Errors are JSON: `{"error": "..."}`.

Trackers and web seeds on `localhost` or a local IP address (`127.x`, `10.x`,
`192.168.x` and so on) are dropped from added torrents, as is a magnet's
`xs=` URL, so a torrent can't make the server send requests into your
network. The server logs what it dropped. See
[ARCHITECTURE.md](ARCHITECTURE.md#network-exposure).

`hasMetadata` turns true as soon as the file list is known. `ready` follows
once WebTorrent has also checked any data already on disk, which can take a
while for a large torrent that was partly downloaded before. A `.torrent`
upload has its metadata straight away; a magnet link waits until a peer
sends it, and with no peers it stays pending (`state` turns to `noPeers`).

`state` is one of:

| `state` | Meaning |
| ------- | ------- |
| `connecting` | Looking for peers, fetching a magnet link's metadata, or checking data already on disk |
| `downloading` | Has its metadata and at least one peer |
| `seeding` | Finished: every selected file is downloaded. It keeps uploading while it is listed |
| `noPeers` | No peer connected for about 30 seconds or more. It keeps looking until you remove it |
| `paused` | Paused with the Pause button or `POST .../pause`: no peers and no transfers until it is resumed. Playing one of its videos resumes it |
| `error` | It failed, and WebTorrent stopped it and deleted its files. `errorMessage` says why; `files` is `null`. It stays listed until you delete it or add it again to retry |

Each file's `media` is one of:

| `media` | Extensions |
| ------- | ---------- |
| `video` | `.mp4`, `.m4v`, `.webm`: should play in any current browser |
| `video-may-not-play` | `.mkv`, `.avi`, `.mov`, `.wmv`, `.flv`, `.ts`, `.m2ts`, `.mts`, `.mpg`, `.mpeg`, `.vob`, `.ogv`, `.ogm`, `.3gp`, `.3g2`, `.asf`, `.f4v`, `.divx`, `.rm`, `.rmvb`: worth trying, but the browser may refuse it |
| `subtitle` | `.srt`, `.vtt` |
| `other` | anything else |

Only the extension is checked (case-insensitive), not the codecs inside.
`sample` is `true` for a video that looks like a short sample clip.
`mainFile` is the index of the video to play by default, or `null` if there
is none; `videos` lists the index of every video in the order to show them.
Only `mainFile` and its subtitles are `selected` at first, or every file of a
torrent with no video; the rest are fetched only while they are streamed.
Once a streamed episode is on disk, the next one (the next main-sized video
in `videos`) is selected too, so it is there before it is played.
How they are chosen is in
[ARCHITECTURE.md](ARCHITECTURE.md#choosing-the-media-file).

```sh
curl -X POST localhost:1234/api/torrents -H 'Content-Type: application/json' \
  -d '{"magnet": "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel"}'
curl -X POST localhost:1234/api/torrents -H 'Content-Type: application/x-bittorrent' \
  --data-binary @sintel.torrent
curl -N localhost:1234/api/torrents/events   # Ctrl+C to stop
curl -r 0-1023 -o head.bin \
  localhost:1234/api/torrents/08ada5a7a6183aae1e09d831df6748d566095a10/files/0/stream
```

```
event: torrents
data: [{"infoHash":"08ada5a7…","name":"Sintel",…,"numPeers":0,"state":"noPeers","errorMessage":null}]
```

In the browser, `new EventSource('/api/torrents/events')` reconnects by itself
if the server restarts.

Torrents survive a restart (Decision #13): each one is saved in
`DOWNLOAD_DIR/.torrents` as it changes, with its selected files and whether
it is paused, and added again when the server starts. Their downloaded data
is kept, re-checked at startup ("Checking files" for a while on a large
torrent), and the download carries on from there. Failed torrents are not
restored. Delete `DOWNLOAD_DIR/.torrents` to start with an empty list.

The disk limit (Decision #36) is set on the Settings page (the Settings link
in the header, or `#settings`), next to the Watch on TV address,
and saved in `DOWNLOAD_DIR/.settings.json`, so every device sees the same
limit and it survives a restart. Once the torrents' data reaches it, every
torrent still downloading pauses ("Paused: disk limit reached"), and adding
or resuming one answers `507`. Finished torrents keep seeding, and what is on
disk still plays. Removing a torrent, raising the limit or turning it off
lets the paused ones carry on by themselves. The checkbox turns the limit off
and on; while it is off the number is greyed out and kept for next time. The
same setting is at `/api/settings`:

```sh
curl localhost:1234/api/settings
curl -X PUT localhost:1234/api/settings -H 'Content-Type: application/json' \
  -d '{"diskLimitOn": true, "diskLimit": 50000000000}'   # bytes
curl -X PUT localhost:1234/api/settings -H 'Content-Type: application/json' \
  -d '{"diskLimitOn": false}'                            # off, number kept
curl -X PUT localhost:1234/api/settings -H 'Content-Type: application/json' \
  -d '{"dlnaOn": false}'                                 # DLNA off (3.12)
curl -X PUT localhost:1234/api/settings -H 'Content-Type: application/json' \
  -d '{"searchOn": true}'                                # search on (6.2)
curl -X PUT localhost:1234/api/settings -H 'Content-Type: application/json' \
  -d '{"archiveOn": false}'                              # Internet Archive off (6.4)
curl -X PUT localhost:1234/api/settings -H 'Content-Type: application/json' \
  -d '{"postersOn": false}'                              # search posters off (6.9)
```

Turning search on downloads and starts Prowlarr; `GET /api/prowlarr` shows
how far it got. Ticking sites is at `/api/prowlarr/indexers`, as in the table
above, and how search works is in [Finding torrents with
Search](#finding-torrents-with-search):

```sh
curl localhost:1234/api/prowlarr
curl localhost:1234/api/prowlarr/indexers
curl -X PUT localhost:1234/api/prowlarr/indexers/<name> \
  -H 'Content-Type: application/json' -d '{"on": true}'
curl 'localhost:1234/api/search?q=night+of+the+living+dead&kind=film'
curl -X POST localhost:1234/api/search/add -H 'Content-Type: application/json' \
  -d '{"id": "<id from the search>"}'
```

Files and folders in `DOWNLOAD_DIR` that no torrent owns, for example from a
torrent removed while the server was down, are listed under Settings as
leftover files (Decision #38), each with a Delete button. Nothing is deleted
until you press it. `GET /api/leftovers` lists them and
`DELETE /api/leftovers/<name>` deletes one.

## Layout

```
client/                   frontend source (Vite root)
client/gallery/           component gallery page (step 2.7)
client/src/gallery/       its entries, layout and smoke test
server/app.ts             Express app (createApp), no port binding
server/index.ts           entry point: checks WebRTC can load, then runs start.ts
server/start.ts           creates the torrent client, binds HOST/PORT
server/peer-support.ts    runs without WebRTC when node-datachannel can't load
server/webrtc-stub.ts     stands in for webrtc-polyfill in that case
server/torrent-client.ts  WebTorrent client setup, config from env vars
server/torrents-api.ts    /api/torrents routes
server/torrent-state.ts   torrent state (connecting, noPeers, ...) and failed torrents
server/saved-torrents.ts  saves torrents in DOWNLOAD_DIR/.torrents and loads them at startup
server/atomic-file.ts     writes a file through a temporary file and rename()
server/settings.ts        the user's settings in DOWNLOAD_DIR/.settings.json
server/settings-api.ts    /api/settings
server/search-api.ts      /api/search: search, and add a result by its id
server/search.ts          asks every search source at once and keeps results by id
server/internet-archive.ts the Internet Archive as a search source of stream's own
server/release-name.ts    reads the film or show a search result's name is a version of
server/posters.ts         posters from TMDB and TVmaze, kept in DOWNLOAD_DIR/.posters
server/posters-api.ts     /api/search/poster, /api/posters: posters, images, the TMDB key
server/prowlarr.ts        client for the Prowlarr that stream runs on 127.0.0.1
server/prowlarr-runner.ts starts, stops and restarts that Prowlarr while search is on
server/prowlarr-install.ts downloads Prowlarr from GitHub, checks its sha256, updates it
server/prowlarr-api.ts    /api/prowlarr: its state, the sites it searches, Remove
server/indexers.ts        lists Prowlarr's public sites and ticks them (step 6.4)
server/disk-limit.ts      pauses downloads at the disk limit
server/leftovers.ts       /api/leftovers: files in DOWNLOAD_DIR no torrent owns
server/media-folder.ts    /api/media: the read-only MEDIA_DIR folder of your own videos
server/event-stream.ts    server-sent events broadcaster
server/file-stream.ts     serves a torrent or media folder file over HTTP with Range support
server/file-pieces.ts     which parts of a torrent's file are on disk, for the seek bar
server/keep-awake.ts      keeps a Mac from sleeping while someone is watching (caffeinate)
server/magnet.ts          magnet link validation
server/torrent-sources.ts drops trackers, web seeds and xs= URLs on local addresses
server/media.ts           classifies a torrent's files and picks the one to play
server/tv-playlist.ts     /tv.m3u playlist for VLC on a TV, and /api/tv
server/dlna.ts            DLNA media server: device description, ContentDirectory Browse
server/ssdp.ts            SSDP: announces the DLNA server and answers searches on UDP 1900
server/mdns.ts            mDNS: answers lookups of stream.local on UDP 5353
server/qr-code.ts         the startup QR code of the LAN address
server/network.ts         the machine's LAN addresses and interfaces
client/src/main.tsx       page entry point: wires the modules below together
client/src/api.ts         typed client for /api/torrents
client/src/live-updates.ts  the page's one event stream (Decision #21)
client/src/torrent-form.tsx add a magnet link or .torrent file
client/src/torrent-list.tsx the live torrent list and its file lists
client/src/media-list.tsx   the media folder's videos, under the torrents
client/src/tv-playlist.tsx  Watch on TV on the settings page: the DLNA server's name and the playlist address for VLC
client/src/settings-panel.tsx Settings: the disk limit, usage and leftover files
client/src/search-page.tsx  the Search page (#search) and its result tiles
client/src/search-text.ts   the words on a search result's tile
client/src/search-groups.ts results grouped by film or show (step 6.9)
client/src/poster-settings.tsx Settings: posters on/off and the TMDB key
client/src/search-settings.tsx Settings: search and the Internet Archive on/off, ticked sites + Choose sites, Remove Prowlarr
client/src/help-guide.tsx the Help button and its how-to guide
client/src/ui/            design system components in Preact (Decision #27)
client/src/styles/        design tokens and component styles
public/                   build output served by Express (gitignored)
dist-gallery/             component gallery build for GitHub Pages (gitignored)
.github/workflows/        publishes the gallery from main
Dockerfile                the server's image (step 5.1)
compose.yaml              runs the image with host networking on a Linux box
compose.bridge.yaml       the same on Docker's bridge network (no DLNA)
downloads/                default DOWNLOAD_DIR (gitignored)
test/mocks/               shared test doubles, e.g. the WebTorrent fake
biome.json                Biome lint and format config
```

## Scripts

| Script               | What it does                         |
| -------------------- | ------------------------------------ |
| `npm start`          | Build the frontend, then run the Express server (via tsx) |
| `npm run start:keep-alive` | Like `npm start`, and keeps a Mac from sleeping while someone is watching (`KEEP_AWAKE=1`) |
| `npm run dev`        | Vite dev server                      |
| `npm run build`      | Build the frontend into `public/`    |
| `npm run build:gallery` | Build the component gallery into `dist-gallery/` |
| `npm run typecheck`  | Type-check everything with `tsc`     |
| `npm run lint`       | Lint and check formatting with Biome |
| `npm run lint:fix`   | Apply Biome's safe fixes and format  |
| `npm run format`     | Format only, without lint fixes      |
| `npm test`           | Run the test suite once              |
| `npm run test:watch` | Run tests in watch mode              |
| `npm run test:e2e`   | Build, start the server and play a real video in Chromium with Playwright, and check the page at phone width ([TESTING.md](TESTING.md#end-to-end-test)) |
| `npm run coverage`   | Run tests with coverage              |

The code is TypeScript. `tsconfig.json` only type-checks (`noEmit`): Vite and
Vitest transpile it themselves and `tsx` runs the server, so there is no
compile step. Relative imports keep the `.js` extension (`./app.js` resolves
to `app.ts`), as Node's ESM resolution expects.

## Code style

[Biome](https://biomejs.dev) lints and formats the code, configured in
`biome.json`: 2-space indent, single quotes, semicolons, trailing commas,
80-column lines, sorted imports and the recommended lint rules. Run
`npm run lint` to check and `npm run lint:fix` to fix what it can. Use
`import type` for type-only imports (`verbatimModuleSyntax` enforces it), and
prefix unused parameters with `_`, such as Express's `req`.
Comments explain why, not what.

See [TESTING.md](TESTING.md) for test conventions.
See [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together and
the WebTorrent constraints that shape the design.
See [PROJECT_MANAGEMENT.md](PROJECT_MANAGEMENT.md) for the project tracker and
how work is planned.
