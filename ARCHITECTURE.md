# Architecture

How the pieces of `stream` fit together, and the WebTorrent constraints that
shape the remaining steps. For setup and scripts see [README.md](README.md);
for the plan see [PROJECT_MANAGEMENT.md](PROJECT_MANAGEMENT.md).

## Today

```
browser                                   Node (server/)
┌──────────────────────────────┐          ┌───────────────────────────────┐
│ client/index.html            │  GET /   │ createApp({ client, ... })    │
│ client/src/main.tsx (Preact, │ ───────▶ │   express.static(public/)     │
│ bundled by Vite into         │          │   GET /api/client (status)    │
│ public/assets/): add form,   │ ◀─ SSE ─ │   /api/torrents (add, list,   │
│ live torrent list, media     │          │     remove, pause, resume)    │
│ folder, player, #settings,   │          │   /api/torrents/events (SSE)  │
│ #search                      │          │                               │
└──────────────────────────────┘          │   .../files/:index/stream     │
                                          │     (HTTP Range, ?play)       │
VLC on a TV                               │   .../files/:index/select     │
┌──────────────────────────────┐ /tv.m3u  │   .../files/:index/pieces     │
│ playlist, then stream URLs   │ ───────▶ │   .../subtitles.vtt           │
│ or Local network (DLNA)      │ ◀─ SSDP ─│   /api/media (MEDIA_DIR)      │
└──────────────────────────────┘ /dlna/*  │   /api/settings and leftovers │
                                          │   /tv.m3u, /api/tv, /dlna/*   │
                                          │   /api/search, /api/prowlarr  │
phone, laptop                             │   404 for everything else     │
┌──────────────────────────────┐  mDNS    │ SSDP (UDP 1900), mDNS (5353)  │
│ http://stream.local:1234     │ ───────▶ │ keep-awake (KEEP_AWAKE=1)     │
└──────────────────────────────┘          │ WebTorrent client (start.ts)  │
                                          │   TCP, uTP, DHT, WebRTC       │
                                          │ DOWNLOAD_DIR, .torrents/      │
                                          │   (saved list, Decision #13), │
                                          │   .settings.json, .prowlarr/  │
                                          └──────┬─────────────┬──────────┘
                              child process,     │             │ https
                              127.0.0.1 only     ▼             ▼
                                     ┌────────────────┐ ┌───────────────┐
                                     │ Prowlarr       │ │ archive.org   │
                                     │ while searchOn │ │ search and    │
                                     │ ▶ ticked sites │ │ .torrent      │
                                     └────────────────┘ └───────────────┘
```

`server/start.ts` creates the client with `createTorrentClient()` from
`server/torrent-client.ts` and passes it to `createApp()`. The routes in
`server/torrents-api.ts` add torrents with `addTorrent()` and remove them with
`removeTorrent()`, which apply Decision #4. `server/tv-playlist.ts` adds the
TV routes, and `server/saved-torrents.ts` keeps the torrent list across
restarts. `start.ts` also starts the DLNA announcements (`server/ssdp.ts`,
routes in `server/dlna.ts`), the `stream.local` responder (`server/mdns.ts`)
and, with `KEEP_AWAKE=1`, `server/keep-awake.ts`; `server/media-folder.ts`
serves `MEDIA_DIR`. Search (milestone M7) is `server/search-api.ts` over
`server/search.ts`, with Prowlarr run by `server/prowlarr-runner.ts` and the
Internet Archive asked by `server/internet-archive.ts`; see [Searching for
torrents](#searching-for-torrents). The API is listed in the
[README](README.md#api).

### Adding torrents safely

`client.add()` accepts far more than magnet links and `.torrent` files: a
string it can't parse is fetched as an HTTP(S) URL or read as a **file path on
the server**. So the API never passes user input straight to it:

1. A magnet link must pass `isMagnetURI()` (`server/magnet.ts`): `magnet:?`
   with a v1 `urn:btih:` info hash, at most 8 KiB.
2. Magnets and uploaded `.torrent` files are parsed with `parse-torrent`, which
   gives the info hash and rejects bad files with `400`.
3. `filterSources()` drops its `xs=` URL, and trackers and web seeds on local
   addresses (see [Network exposure](#network-exposure)).
4. The *parsed* object is passed to `addTorrent()`, so WebTorrent doesn't
   re-interpret the input.

The info hash is checked against `client.torrents` first, so adding a torrent
twice returns `409` instead of WebTorrent's asynchronous "Cannot add duplicate
torrent" error. Two requests for the same new torrent at the same instant can
both pass that check; WebTorrent then destroys one of them (not always the
later one) and logs it, and the other keeps running.

Uploads are the raw request body with `Content-Type: application/x-bittorrent`
rather than multipart form data, so no upload library is needed; the browser
can `fetch()` a `File` directly. The body is capped at 10 MiB, about the size
of a 100 GB torrent's file with 256 KiB pieces.

Not supported: v2-only (`urn:btmh:`) magnets, which `parse-torrent` can't give
an info hash for, and `.torrent` URLs, which would make the server fetch
arbitrary URLs.

### Metadata

`GET /api/torrents/:infoHash` reports a torrent's files once WebTorrent has
its metadata (the info dictionary): straight away for a `.torrent` upload,
and from peers for a magnet link. Until then it answers `200` with
`hasMetadata: false` and `files`/`length` set to `null`, a normal state
rather than an error.

`hasMetadata` checks `torrent.metadata`, which is set when the metadata
arrives. `torrent.ready` comes later: WebTorrent first verifies any data
already on disk, which for a large, partly downloaded torrent can take a
while. Both are reported; the file list doesn't wait for `ready`.

A magnet link whose swarm has no peers stays pending indefinitely; nothing
times out, but its state turns to `noPeers` (Decision #15, see
[State and events](#state-and-events)). File `index` is the torrent's own file order, so
later steps (3.1, 3.2) can address a file by it. File `path`s are relative to
`DOWNLOAD_DIR`; `parse-torrent` normalises them, so `..` and absolute paths
in a hostile `.torrent` can't place files outside it (Decision #16).

### Choosing the media file

Once the file list is known, `selectMedia()` in `server/media.ts` classifies
each file and picks the one to play. It is a pure function of the file list
(`index`, `name`, `path`, `length`), so it is unit-tested on its own.

- **Classification is by extension only**, ignoring case. `.mp4`, `.m4v` and
  `.webm` are `video`: every current browser plays them with common codecs.
  `.mkv`, `.avi`, `.mov`, `.ogv` and other video containers are
  `video-may-not-play` and still listed (Decision #3): Chrome often plays
  `.mkv` with H.264 or VP9, and the player (4.2a) shows the real error when it doesn't.
  `.ogv` is in this group because Safari has never played Ogg and Chrome has
  deprecated Theora. `.srt` and `.vtt` are flagged as `subtitle` for 3.4.
  The full list is in the [README](README.md#api).
- **No codec checks yet.** The 4.1 audit (Decision #5) was meant to inform
  this filter but hasn't run: it needs `ffprobe` and real files. So an
  `.mp4` holding HEVC or AC-3 audio is still reported as `video`. Codec-level
  checks come with 4.1 and 4.2b (Decision #17); 4.2a only reports what the
  browser says.
- **Samples.** A video with the word `sample` or `samples` in its path that
  is under a quarter of the size of the largest video is a `sample`. The
  size check keeps a film called "The Sample" from being skipped, and a
  torrent whose only video is a sample still plays it.
- **Main-sized videos** are those at least a third of the size of the
  largest video: both parts of a CD1/CD2 film, every episode of a season
  (even next to a double-length finale), or two encodes of the same film.
  Trailers and most extras are smaller.
- **`mainFile`** is the first main-sized video in list order that should
  play, or else the first one that may not. So a film's `.mp4` encode wins
  over its larger `.mkv`, a season starts at episode 1, and a short `.mp4`
  trailer never beats a full-length `.mkv`.
- **`videos`** lists every video: main-sized ones, then smaller ones, then
  samples. Within each group, episodes come first in watching order, then
  the rest in path order. Paths compare numerically (`Episode 2` before
  `Episode 10`) with a fixed locale.
- **Episodes** (step 3.14, `server/episodes.ts`): a video whose path names a
  season and episode (`S01E02`, `1x02`, `Season 1 Episode 2`, or a
  `Season 1` / `Show S01` folder with `E02` or `02 - Title` in the file) gets
  an `episode` with its show, numbers and a title such as
  `Show S01E02 - Title`, with release details like `1080p` and `x264` cut
  off. Episodes sort by show, season and episode. The player, `/tv.m3u` and
  DLNA show that title instead of the file name; a torrent of one episode is
  named by it rather than by the torrent's release name. The page's file
  list shows it above the path. In DLNA, a torrent with episodes of more
  than one season gets a `Season N` folder per season (ObjectID
  `<infoHash>/s<N>`), followed by its other videos; one season stays flat.

These heuristics haven't been tried on real torrents yet (Decision #19).

### Downloading only what is watched

Decision #18: `addTorrent()` adds every torrent with `deselect: true`, so
nothing downloads until files are selected. `TorrentSelection`
(`server/torrent-selection.ts`) selects them once the file list is known: at
once for a `.torrent` upload, on `metadata` for a magnet link.

- **What is selected.** `mainFile` and its subtitles. A torrent with no video
  (music, an ISO) has nothing to choose between, so every file is selected.
- **Subtitles** go with a video when their name is the video's name,
  optionally followed by a language code: `Sintel.srt`, `Sintel.en.srt` and
  `Subs/Sintel.pt_BR.vtt` all go with `Sintel.mp4` (`matchSubtitles()` in
  `server/media.ts`, Decision #20). Folders are ignored.
- **Another video.** `POST /api/torrents/:infoHash/files/:index/select`
  adds a video and its subtitles. Nothing is dropped, so switching episodes
  keeps a partial download going. Only videos can be selected (`400`).
- **The next episode** (step 3.13). Once a main-sized video that is being
  streamed is on disk, the next main-sized video in `videos` order is
  selected with its subtitles (`nextEpisode()` in `server/media.ts`,
  `EpisodePrefetch` in `server/episode-prefetch.ts`). Any `GET` of the
  stream counts, so it works from the page, the TV playlist and DLNA alike.
  Waiting for the playing episode keeps the two from sharing bandwidth, and
  it only goes one episode ahead: the one after starts when the next is
  played. Extras, samples and the last episode fetch nothing, and nor does
  an episode whose remaining bytes would pass the disk limit (4.3).
  When both videos are episodes by name (3.14) the next one is fetched,
  gaps and all; when only one is (an episode then a film) it isn't. When
  neither is, the next one's path must carry a number one higher at the
  first number that differs (`01 - Pilot` then `02 - Paper`, `CD1` then
  `CD2`), so a film's second copy (`.mp4` and `.mkv`, `720p` and `1080p`)
  isn't fetched. An unrecognised numbered pack with a gap (`Episode 2`
  then `Episode 10`) stops there until the later one is played.
- **Play next** (step 3.15). Each video in `GET /api/torrents/:infoHash`
  carries `next`, the index `nextEpisode()` gives it, and each media folder
  video the `next` id (5.3). When a video ends the browser player shows
  "Next: ..." with a 10-second countdown, Play now and Cancel, then opens the
  next one's player address, which starts by itself. Pressing Play or
  seeking back cancels it. The TV routes need nothing: VLC plays the
  playlist on, and DLNA leaves it to the TV.
- **Streaming is separate.** A read stream fetches the range being played
  whether or not its file is selected, so any file plays at once. The
  selection only decides what keeps downloading in the background.
- **Bookkeeping.** WebTorrent's files don't say whether they are selected,
  so `TorrentSelection` remembers it in a `WeakMap` per torrent. A piece that
  spans two files is downloaded whole, so a few kilobytes of a neighbouring
  unselected file can land on disk.

Decision #23: progress and state follow the selection. A summary's
`progress` is the selected files' downloaded bytes over `selectedLength`,
and `seeding` means every selected file is done, rather than
`torrent.progress` and `torrent.done`, which count every file. So a film
shows 100% and Seeding when the film is on disk, whatever extras it skipped.
Before the file list is known, `selectedLength` is `null` and `progress` is
WebTorrent's own (0).

### State and events

Every torrent summary carries a `state`, worked out by `torrentState()` in
`server/torrent-state.ts` from the torrent's fields each time it is read, so
`GET /api/torrents`, `GET /api/torrents/:infoHash` and the event stream always
agree:

| State | When |
| ----- | ---- |
| `error` | WebTorrent hit an error and destroyed the torrent |
| `paused` | Paused by the user (see [Pausing](#pausing)), whatever else it is doing |
| `seeding` | Every selected file is on disk (Decision #23). It keeps uploading while it is in the client, peers or not |
| `noPeers` | No peer connected, and WebTorrent's `noPeers` check has fired since the last one did |
| `connecting` | Looking for peers, fetching a magnet link's metadata from them, or checking data already on disk |
| `downloading` | Metadata known and at least one peer connected |

WebTorrent only reports two of these through events, so `TorrentWatch`
remembers them:

- **`noPeers`.** Every 30 seconds WebTorrent emits `noPeers` once for each
  discovery source (`tracker`, `dht`, `lsd`, `ut_pex`) that has found no
  peers. LSD and PEX find none for almost every torrent, so the event alone
  says little; the state only counts it while `numPeers` (connected wires) is
  0, and a `wire` event clears it. A new torrent therefore shows `connecting`
  for about 30 seconds before `noPeers`.
- **Errors.** A torrent error destroys the torrent (deleting its files, since
  `destroyStoreOnDestroy` is set) and removes it from `client.torrents` before
  `error` is emitted, so it would simply vanish. `TorrentWatch` keeps its last
  summary with `state: 'error'` and `errorMessage` until it is deleted
  (`DELETE` answers `204`) or the same torrent is added again, which is how
  the user retries. At most 50 are kept. It ignores the error WebTorrent gives
  the duplicate when one torrent is added twice at once. `addTorrent()` still
  attaches its own logging `error` listener, so torrent errors never reach the
  client's fatal handler.

### Pausing

Each row has a Pause/Resume button (`POST .../pause` and `.../resume`).
WebTorrent's own `torrent.pause()` only stops new peers from connecting: wires
that are already open keep downloading and uploading. So `pauseTorrent()` in
`server/torrent-client.ts` also destroys every wire, remembering the addresses
of the peers it dialled itself, and `resumeTorrent()` calls `resume()`, adds
those peers back and re-adds the torrent's web seeds; trackers and the DHT find
the rest. Pausing keeps the data and the selection. Opening the player on a
paused torrent resumes it, since the video would otherwise never buffer.

WebTorrent 3.0.21 crashes the server when an encrypted peer connects to a
paused torrent: it turns the peer away, then finishes the encryption handshake
anyway and reads the swarm it just dropped. `guardPeerHandshake()`
(`server/peer-handshake.ts`, applied by `createTorrentClient()`) makes
`Peer.handshake()` skip peers that are already gone.

`GET /api/torrents/events` is a [server-sent events][sse] stream of the same
list as `GET /api/torrents`, as `torrents` events. `EventStream`
(`server/event-stream.ts`) sends it on connect, then checks once a second and
sends it again only if it changed. While anything transfers, speeds change
every second, so an active swarm still updates each second; an idle list costs
nothing but a `: keep-alive` comment every 15 seconds, which stops proxies and
browsers from dropping a quiet stream. One timer serves every connection and
runs only while one is open. It reads the list rather than listening to
torrents, so removing a torrent leaves no listeners behind, and a client whose
socket buffer is full is skipped until it drains, then gets the latest list.
`server.closeAllConnections()` in `server/start.ts` ends open streams on
shutdown.

[sse]: https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events

### Event stream limits

Each open stream holds an HTTP/1.1 connection, and browsers allow about six
per origin, so several tabs could starve the video Range requests coming in
M4 (Decision #21). The page therefore keeps **one** stream, and only while
it is visible: `startLiveUpdates()` (`client/src/live-updates.ts`) closes it
when the Page Visibility API reports the tab hidden and opens a new one when
it is shown, and the server sends the whole list on connect. On the server,
`GET /api/torrents/events` answers `503` with `Retry-After: 10` once
`MAX_EVENT_STREAMS` (32) are open. HTTP/2 would remove the per-origin limit,
but browsers only use it over HTTPS.

`EventSource` reconnects by itself after a dropped connection, but treats a
non-200 answer such as that `503` as final. The page tells the two apart by
`readyState` in its `error` handler: still `CONNECTING` is a drop, which it
reports and leaves to the browser; `CLOSED` is a refusal, which it reports
and retries itself every 10 seconds. Either way a red message appears above
the list and the list is dimmed until the stream opens again.

## The page

`client/src/main.tsx` only wires modules together; each module takes what it
needs as arguments, so it can be tested in jsdom (see
[TESTING.md](TESTING.md#client-tests)). A page module (`.tsx`) makes its own
root element, such as the list's `<section>`, hands it to `main.tsx`, and
renders its content into it with Preact's `render()` whenever its state
changes (step 3.5a). Its methods (`update()`, `setShown()`, `open()` and so
on) are how `main.tsx` and the tests drive it:

| Module | Does |
| ------ | ---- |
| `api.ts` | `createApi()`: typed calls to `/api/torrents`. A non-2xx answer throws `ApiError` carrying the server's `error` text, which the UI shows as is, so validation stays on the server |
| `torrent-form.tsx` | Adds a magnet link (JSON) or a `.torrent` file (the `File` as the raw body) |
| `torrent-list.tsx` | One row per torrent, keyed by info hash and updated in place, so the once-a-second updates never rebuild what the user is focused on. A row fetches `GET /api/torrents/:infoHash` when it is expanded, and again only when its metadata arrives. Remove asks first, since it deletes the files; Retry adds a failed torrent's magnet link again (Decision #22) |
| `live-updates.ts` | The page's event stream (above) |
| `format.ts` | Sizes, speeds, percentages and state labels, including "Checking files" for a `connecting` torrent with `hasMetadata && !ready` (Decision #24); subtitle track names and the player's stats line |
| `buffer-health.ts` | Step 3.5, as pure functions: seconds buffered ahead of the playhead from `video.buffered`, the video's average bitrate (file size over duration), and whether the download is too slow to keep up. See [Buffer health](#buffer-health) |
| `media-error.ts` | The player's messages for each `MediaError` code and for a sound-only video (step 4.2a), as pure functions |
| `media-list.tsx` | Step 5.3: the videos in the server's media folder (`MEDIA_DIR`) under the torrents, each with Play, from `GET /api/media`. Hidden when the server has none. See [Your own media folder](#your-own-media-folder) |
| `help-guide.tsx` | Step 2.8: the Help guide's text (`HELP_SECTIONS`) and the `HelpGuide` dialog, opened by the Help button or `?` and once on a first visit (`stream.helpSeen` in `localStorage`). Update its text when a step changes what someone does on the page or in VLC |
| `pieces-map.ts` | Step 3.9, as pure functions: the seek bar's downloaded and buffered spans, the gradient that draws them and the text screen readers get. See [Player controls](#player-controls) |
| `tv-playlist.tsx` | The **Watch on TV** section of the settings page (step 3.11): asks `GET /api/tv` for the playlist's address and, from 3.12, the DLNA server's name to look for in VLC's Local network; shows the address with a Copy button where the page has a clipboard, and hides itself when the server can't answer. See [Watching on a TV](#watching-on-a-tv) |
| `settings-panel.tsx` | The **Disk space** section of the settings page (Decision #36): usage, the disk limit form and the leftover files with their Delete buttons (#38). Also `diskFullMessage()`, the warning banner the list shows while a torrent is `diskFull`, since the usage itself is only on the settings page. See [Disk limit and settings](#disk-limit-and-settings) |
| `search-settings.tsx` | Step 6.4: the **Search** section, first on the settings page: the search and Internet Archive switches, Prowlarr's download and start (polled every 2 s), the ticked sites with a Choose sites dialog of every site and a filter box (step 6.8), and Remove Prowlarr. See [Search in Settings](#search-in-settings-step-64) |
| `search-page.tsx` | Step 6.3: the search page at `#search`, opened from the Search link in the header. One box, Any/Film/TV, and season and episode boxes for TV; results as compact `SearchResultTile`s (`search-text.ts` writes their words), 30 at a time; Add sends the result's id and goes back to the list. See [Searching for torrents](#searching-for-torrents) |
| `player-route.ts` | The page's addresses: the player at `#play/<infoHash>/<index>`, the settings page at `#settings` and, from 6.3, the search page at `#search`, opened from the Settings and Search links in the header. `main.tsx` shows the list, the player, the settings page or the search page on `hashchange`, so Back closes the player or the settings and a link opens either on another device. The TV address and the disk space are on their own page because each is set once and rarely changed, which keeps the list page to adding and watching torrents |
| `player.tsx` | `createPlayer()`: fetches the torrent, starts the video's background download if it isn't selected (Decision #18), and shows `VideoPlayer` with the stream URL and a `<track>` per matched subtitle. Maps media events to a status line: Loading, Buffering, "Waiting for data from peers" after 5 s of `waiting` or on `stalled` while waiting, and, from 4.2a, a message per `MediaError` code naming the file and its container (`media-error.ts`): not supported, can't decode, or cut off with a Retry that reloads the stream and seeks back. A video whose metadata loads with `videoWidth` 0 gets a sound-only warning. Errors and the warning use the status banner's look and stay up through later `playing` events until the next load. Closing removes the `src` and calls `load()`, which aborts the range request so the server stops prioritising its pieces. The stats line follows the page's one event stream (Decision #21) and, from 3.5, adds the seconds buffered ahead; a separate warning line says when the download is slower than the video ([Buffer health](#buffer-health)) |

Response types are imported from `server/torrents-api.ts` with `import type`,
which the build erases, so the client and server can't drift apart.

### Design system

Decision #27: our own components on native HTML, no component library. The
page is small and is opened on phones and TV browsers, so it ships Preact
(step 3.5a; the page's script went from 12 to 18 kB gzipped, was about
24 kB with the custom player controls of 3.6 to 3.9, and is about 30 kB
with the search page and Search settings of 6.3 and 6.4) and plain CSS:

- **Tokens** in `client/src/styles/tokens.css`: colour roles (including
  `--color-warning`, for something that still works but needs attention,
  such as "may not play" or a sound-only video), one colour per
  torrent state (plus `checking`), a 4 px spacing scale, a type scale, radii,
  the focus ring, control height, dot sizes, layout widths, the dialog
  backdrop and the disabled and stale opacities. Nothing else hard-codes a
  colour, length or opacity (Decision #29); `client/src/styles/styles.test.ts`
  fails on any such literal in `components.css` and on any `var()` that no
  token defines.
- **Themes** (Decision #30): dark values apply under `prefers-color-scheme:
  dark`, unless `data-theme="light"` is set on `<html>`; `data-theme="dark"`
  forces them. The two dark blocks must match, which the same test checks.
  The gallery uses this; the main page has no switch yet.
- **Components** in `client/src/ui/`, Preact function components that take
  plain data as props, styled by `client/src/styles/components.css`:
  `Button`, `Field`, `StateBadge`, `ProgressBar` (native `<progress>`),
  `FileList`, `TorrentRow`, `SearchResultTile` (6.3), `StatusBanner`, `ConfirmDialog` (native
  `<dialog>`, shown by `confirmDialog()`) and `VideoPlayer` (a `<video>`,
  3.4, with our own `PlayerControls` and `PlayerMenu` over it from 3.6 and
  3.7, driven by the `useVideoControls()` hook; see
  [Player controls](#player-controls)), with `LinkButton` for actions that
  are navigation, such as Play. None of them calls the API, so the component
  gallery renders them with `client/src/sample-data.ts`. State lives in the
  page modules, which render the components again on every change; Preact
  keeps the elements that didn't change, so focus and screen reader
  announcements behave as before. The Help guide (`HelpGuide`) holds its own
  open state with hooks. `useUniqueId()` (`ui/dom.ts`) gives label and ARIA
  ids, since Preact's `useId()` repeats across the page's render roots.
- **Gallery** (step 2.7): `client/gallery/index.html` shows every component
  in each state, plus the add form and torrent list with a stubbed API. The
  states are one registry, `client/src/gallery/entries.tsx`, which the page
  and its smoke test both walk. Add an entry for each new component or state.
  It is published to GitHub Pages from `main`; see the
  [README](README.md#component-gallery).

Use these for new UI rather than adding styles. By 3.11 the gallery showed
twelve component groups (the nine above, plus the add form, torrent list and
Watch on TV), past Decision #27's "about ten", and the custom player controls
(3.6 to 3.9) add about six more with their own state. So step 3.5a moved the
components to Preact before 3.6, with the page looking and behaving the
same: the gallery and the page render pixel for pixel as before. The tokens,
`components.css` and its class names, the gallery registry and the rules
above stayed as they were. JSX is compiled by Vite with `jsxImportSource:
preact` from `tsconfig.json`; there is no Preact Vite plugin or `preact/compat`.

## Target design

The torrent client runs **in the Node server**, not in the browser
(Decision #1, below). The browser is a UI and a `<video>` element; it never
talks to peers itself.

```
any device on the LAN                     Node server
┌─────────────────────────────┐           ┌──────────────────────────────────────┐
│ UI: magnet / .torrent form  │ ── API ─▶ │ Express routes under /api            │
│ status view                 │ ◀─ SSE ── │   │                                  │
│ <video src=".../stream">    │ ◀ Range ─ │ WebTorrent client ◀─▶ peers:         │
└─────────────────────────────┘   (HTTP)  │   chunk store on disk   TCP, uTP,    │
                                          │                         DHT, WebRTC  │
                                          └──────────────────────────────────────┘
```

- **Peers.** The Node client connects over TCP and uTP, finds peers through
  the DHT, UDP/HTTP trackers and local service discovery, and also over WebRTC
  when it is given an implementation. So it joins ordinary BitTorrent swarms
  and WebTorrent (browser) swarms alike.
- **Streaming.** The browser plays a plain HTTP URL. The server answers
  `Range` requests with `file.createReadStream({ start, end })`, which also
  makes WebTorrent fetch the pieces for that range first.
- **Status.** Speed, peers and progress are pushed to the browser with
  server-sent events.
- **Torrent state lives on the server**, so every device on the LAN sees the
  same torrents.

### Why not in the browser

A browser client can only reach WebRTC peers through `wss://` trackers: no
TCP, uTP or DHT. Most public torrents have no WebRTC seeders, so they would
show zero peers. Running the client in Node removes that limit and some
other browser-only problems:

| Problem in the browser | On the server |
| ---------------------- | ------------- |
| Only WebRTC peers | TCP, uTP, DHT and WebRTC |
| Vite leaves out the Node built-ins `events` and `path` that WebTorrent needs; the bundle breaks at runtime | WebTorrent runs as a normal Node package; nothing to bundle |
| `file.streamTo` needs a service worker, and service workers need HTTPS on LAN URLs | `<video>` plays a plain HTTP URL from any device |
| Storage limited to browser quota or memory | Chunk store on disk |
| Codec fixes only via FFmpeg.wasm | Native `ffmpeg` can be used later (4.4) |

The costs: the server needs disk space and an open port for incoming peers,
and it uploads to the swarm while it has a torrent (see [Seeding](#seeding)).

## WebTorrent in Node

Checked against the installed `webtorrent@3.0.21`. `server/torrent-client.ts`
implements this.

### Creating the client

```ts
import WebTorrent from 'webtorrent';
import wrtc from 'webrtc-polyfill';

const client = new WebTorrent({
  torrentPort, // 6881
  dhtPort, // 6882
  natUpnp: portMapping, // false unless PORT_MAPPING=1
  natPmp: portMapping,
  tracker: { wrtc },
});
```

- **DHT, LSD, TCP and uTP** are on by default. uTP uses the optional native
  `utp-native` package; if it fails to load, WebTorrent falls back to TCP
  only (`WebTorrent.UTP_SUPPORT` is `false`). With uTP loaded, WebTorrent
  tries each IPv4 peer over uTP first and only falls back to TCP after four
  failed attempts (about 41 s), so on a network that blocks UDP peers connect
  slowly. Accepted for now (Decision #26).
- **WebRTC** uses `webrtc-polyfill` (backed by `node-datachannel`, a native
  module). In `webtorrent@3` its peer library, `@thaunknown/simple-peer`,
  already imports the polyfill, so WebRTC works even without `tracker.wrtc`.
  We still pass it and list `webrtc-polyfill` in `package.json`, so WebRTC
  doesn't rely on another package's import.
- **Without `node-datachannel`** (Decision #10). The import chain
  `webtorrent` → `bittorrent-tracker` → `simple-peer` → `webrtc-polyfill` →
  `node-datachannel` is static, so if its binary is missing, importing
  `webtorrent` throws and the server can't start. `server/index.ts` therefore
  `require()`s `node-datachannel` first (`checkWebRTC()` in
  `server/peer-support.ts`). If that fails, it registers a module resolve
  hook (`module.registerHooks()`) that sends `webrtc-polyfill` to
  `server/webrtc-stub.ts`, then imports the rest of the server from
  `server/start.ts`. The hook has to be in place before anything imports
  `webtorrent`, because modules are resolved before any code runs. With the
  stub, simple-peer finds no `RTCPeerConnection`, and the client gets
  `tracker: { wrtc: false }`, so WebSocket trackers (which only find WebRTC
  peers) are skipped. The startup log lists what the client can use.
- `client.on('listening')` fires once it is bound; `client.address()` gives
  the peer port. `TORRENT_PORT` (TCP and uTP) and `DHT_PORT` (UDP) default
  to `6881` and `6882`, fixed so they can be forwarded on the router; `0`
  picks a random port. Without incoming connections the client still works,
  but finds fewer peers.
- Each torrent added before the client is listening waits with its own
  `client.once('listening')`. Restoring ten or more saved torrents at startup
  would trip Node's `MaxListenersExceededWarning`, so `allowListeningWaiters()`
  raises the limit by the number restored until the client is listening.
- The peer ports bind to `0.0.0.0` whatever `HOST` says. `HOST` only
  restricts the HTTP port (Risks & Decisions #8).
- **UPnP and NAT-PMP are on by default in WebTorrent**: once listening, the
  client would ask the router to forward the peer port. Decision #7 turns
  them off unless `PORT_MAPPING=1` is set.
- A port that is already in use makes the constructor emit `error`;
  `server/start.ts` logs which port and exits with status 1.
- A torrent's own errors (a bad store, invalid metadata) are re-emitted on
  the client when the torrent has no `error` listener, which would stop the
  server. `addTorrent()` always adds one, so a failing torrent only logs.
- Destroy the client on `SIGINT`/`SIGTERM` so it stops announcing and closes
  its sockets. `server/start.ts` does this; a second signal exits at once.
- **Garbled tracker peers.** `bittorrent-tracker` 11.2.3 (the latest, via
  `webtorrent` 3.0.21) builds addresses from an HTTP tracker's non-compact
  peer list as `` `${peer.ip}:${peer.port}` ``, but `bencode` 4 decodes `ip`
  as a `Uint8Array`, so the address is its bytes joined by commas
  (`49,56,53,…:6944`) and every connection fails a DNS lookup. Ubuntu's
  tracker answers IPv6 announces this way, so the first real-swarm check
  (Risks #9) found no peers at all. `addTorrent()` wraps the torrent's
  `addPeer()`, which trackers, the DHT and PEX all go through, and
  `repairPeerAddress()` (`server/peer-address.ts`) decodes those addresses
  first. Remove it once `bittorrent-tracker` decodes `ip` itself.
- **DHT bootstrap.** The DHT (`bittorrent-dht` via `k-rpc-socket`) starts by
  asking a few bootstrap routers for nodes. It looks their names up with
  `dns.lookup()` and no address family, then sends over an IPv4 socket. Since
  Node 17 the lookup returns the resolver's first answer, and on a host with
  IPv6 that is an IPv6 address for `dht.transmissionbt.com` (and
  `dht.libtorrent.org`), so the send fails with `EINVAL` and is silently
  dropped. The other default routers, `router.bittorrent.com` and
  `router.utorrent.com`, often don't answer. The DHT then reports `ready`
  with no nodes after 2.5 s and only tries again after 15 minutes, so a
  magnet without trackers finds no peers at all. Found on the owner's Mac.
  `createTorrentClient()` therefore calls `dns.setDefaultResultOrder('ipv4first')`
  for the whole process and passes `DHT_BOOTSTRAP`, which adds
  `dht.libtorrent.org:25401` (Decision #28). HTTP trackers and web seeds still
  reach IPv6-only hosts: Node falls back to IPv6 when there's no IPv4 address.
- `client.get()` and `client.remove()` are async. `remove()` rejects for an
  unknown torrent but reports the destroy through its callback, so
  `removeTorrent()` waits for both.

Pass the client into `createApp()` rather than creating it there, so tests
can hand in the fake (see [TESTING.md](TESTING.md#mocking-webtorrent)) and no
test opens a real port.

### Storage

In Node the default chunk store is `fs-chunk-store`, which writes the
torrent's files under `os.tmpdir()/webtorrent`. Decision #4 keeps that store
but moves it:

- `ensureDownloadDir()` creates the directory at startup and checks it is
  writable, so a bad `DOWNLOAD_DIR` fails before any torrent is added.
- Downloads go in the directory set by `DOWNLOAD_DIR` (default `./downloads`
  in the repo, gitignored; a relative value resolves against the working
  directory), passed as the `path` option to `client.add()` by `addTorrent()`.
- Removing a torrent deletes its files: `addTorrent()` sets
  `destroyStoreOnDestroy: true` and `removeTorrent()` passes
  `destroyStore: true`. So does a torrent failing (Decision #22).
- Shutting down keeps them. `client.destroy()` would destroy every torrent
  with `destroyStoreOnDestroy` and delete every download, so
  `destroyTorrentClient()` first destroys each torrent with
  `destroyStore: false`.
- The torrent list survives a restart; see
  [Restoring torrents after a restart](#restoring-torrents-after-a-restart).
- The torrents' data is kept under the disk limit in the settings; see
  [Disk limit and settings](#disk-limit-and-settings).

### Restoring torrents after a restart

Decision #13. `SavedTorrents` (`server/saved-torrents.ts`) keeps one entry
per torrent in `DOWNLOAD_DIR/.torrents`:

- `<infoHash>.json`: when it was added, its magnet link (after
  `filterSources()`), whether it is paused and its selected file indexes
  (`null` until the file list is known).
- `<infoHash>.torrent`: the metadata, written once it is known (at once for an
  upload, from peers for a magnet link), so a restored magnet doesn't have to
  fetch it again.

The router saves the JSON when a torrent is added, when its selection grows
(`TorrentSelection`'s change callback), and on pause and resume. It deletes
both files on `DELETE` and when the torrent fails. Writes go through a
temporary file and `rename()`, run in order per torrent, and only log on
failure: a torrent that can't be saved still runs. Shutdown waits for pending
writes.

At startup `start.ts` loads every entry before the HTTP server listens and
passes them to `createApp()`, which adds them again in the order they were
first added, through `filterSources()` and `addTorrent()` like a new one:

- **Data on disk.** WebTorrent verifies the pieces already in
  `DOWNLOAD_DIR`, so the torrent shows "Checking files" for a while (Decision
  #24) and then carries on from where it was.
- **Selection.** `TorrentSelection.watch()` selects the saved files once the
  file list is known instead of choosing again; indexes that no longer exist
  are dropped, and with none left it chooses as for a new torrent.
- **Paused.** A paused torrent is paused straight after it is added. A
  `.torrent` has no `x.pe=` peer addresses, so the magnet's are kept with it,
  and `resumeTorrent()` dials them, since WebTorrent ignored them while
  paused.
- **Unreadable entries** (bad JSON, a magnet for another info hash, anything
  that isn't a magnet link) are logged, skipped and left on disk. An
  unreadable `.torrent` falls back to the magnet link.

`.torrents` sits inside `DOWNLOAD_DIR`, so a torrent whose top folder is
named `.torrents` could overwrite an entry. That is accepted: entries are
validated like API input, so the worst it can do is add or drop a torrent,
which anyone on the LAN can already do (Decision #12). Files that no torrent
owns are listed for the user to delete; see
[Leftover files](#leftover-files).

### Disk limit and settings

Decision #36. Since 4.3a keeps downloads across restarts, `DOWNLOAD_DIR` only
grows, so the user sets a limit on the page.

- **Where settings live.** `SettingsStore` (`server/settings.ts`) keeps them
  in one JSON file, `DOWNLOAD_DIR/.settings.json` (`{"diskLimitOn": <bool>,
  "diskLimit": <bytes> | null, "dlnaOn": <bool>}`, the last from 3.12), written like the saved torrents through `writeFileAtomically()`
  (`server/atomic-file.ts`) and queued so quick changes land in order. It
  sits with the downloads it limits, needs no dependency, and is the same on
  every device, unlike browser storage; VLC on the TV has no page anyway.
  `DISK_LIMIT_GB` only sets the value used until one is saved; a saved
  "off" wins over it too. On/off is kept apart from the number, so the page's
  checkbox can turn the limit off and back on without retyping it; only
  `activeDiskLimit()` (the number while on, else none) reaches `DiskLimit`. An unreadable file is logged, ignored
  and left on disk. Considered: an env var alone (can't change it from the
  page), `localStorage` (per device, while the server enforces it), SQLite
  via `node:sqlite` (too much for one value) and npm config libraries.
- **API.** `GET /api/settings` answers the settings plus `diskUsed` and
  `diskLimitReached`; `PUT` takes any of the keys, keeps the rest, applies
  at once and saves. Turning it off keeps the number; turning it on with no
  number, or any bad value, is `400`. A `diskLimit` sent without
  `diskLimitOn` (as before the checkbox) turns the limit on for a number and
  off for `null`, and a file saved before the checkbox reads the same way.
- **Usage.** `DiskLimit` (`server/disk-limit.ts`) adds up
  `torrent.downloaded` over the running torrents: WebTorrent counts verified
  and partly downloaded pieces, which is what their files hold on disk.
  Files no torrent owns aren't counted. The files are sparse, so a file
  manager shows each at full size from the start while `du` shows the real
  usage; checked with a local seeder, where a 24 MB file at a 10 MB limit
  stopped at 10.0 MB on disk.
- **At the limit.** Checked every second and after a `PUT` or `DELETE`.
  Once usage reaches the limit, every torrent with selected files still to
  download is paused with `pauseTorrent()` and shows state `diskFull`;
  `POST /api/torrents` and `resume` answer `507`, and `?play` doesn't resume
  a paused torrent (what is on disk still streams). A torrent whose
  selection is done keeps seeding. When usage drops below the limit (a
  torrent removed, the limit raised or removed), the torrents the limit
  paused resume by themselves. One the user pauses or resumes is the
  user's again: a pause by the limit is never saved to `.torrents`, so after
  a restart the limit decides again. A torrent can overshoot by what it
  downloads in one second.

### Leftover files

Decision #38, replacing the automatic cleanup Decision #13 planned:
`DOWNLOAD_DIR` may hold the user's own files, and a delete can't be undone,
so nothing is deleted without the user asking. `server/leftovers.ts`:

- `GET /api/leftovers` lists the top-level files and folders no running
  torrent's files are under (`.torrents`, `.settings.json` and its temporary
  file are never listed), with what each takes on disk (blocks, like `du`;
  symbolic links are not followed), biggest first. While any torrent is
  still fetching its file list it may own any entry, so the answer is
  `{"pending": true}` with nothing listed.
- `DELETE /api/leftovers/:name` deletes one, only if the list shows that name
  right now (so `..` or `.torrents` can't be named); `409` while pending.
- The page lists them under Settings, each with a Delete button and a
  confirmation.
- Decision #35: `DELETE /api/torrents/:infoHash` on a multi-file torrent
  also removes the folders its store leaves behind, but only folders with
  nothing left in them.

### Streaming

`GET /api/torrents/:infoHash/files/:index/stream` serves one file of a torrent
(`streamFile()` in `server/file-stream.ts`). `file.createReadStream({ start,
end })` returns a stream for a byte range and prioritises the pieces it
covers, so a `<video>` can start and seek long before the download is done.
The torrent's piece strategy already defaults to `sequential` in
`webtorrent@3`, so no custom piece selection is needed (Decision #2); 3.3's
manual check seeks in a large film to confirm it.

- **Ranges.** Express's `req.range()` parses the header. One byte range gets
  `206` with `Content-Range`; a range past the end gets `416` with
  `Content-Range: bytes */<size>`. No `Range` header, a malformed one, another
  unit or several ranges get the whole file with `200`, as HTTP allows; browsers
  ask for one range at a time. Every response has `Accept-Ranges: bytes` and
  `Content-Length`. A `HEAD` request or an empty file never opens a stream, so
  WebTorrent isn't asked for pieces nobody reads.
- **When it can stream.** As soon as the metadata is in (`409` before that,
  and for a failed torrent). It doesn't wait for `ready`: WebTorrent accepts
  selections while it verifies data already on disk, and the stream yields
  each piece once it is verified or downloaded.
- **Content type.** The file's own `type` (WebTorrent looks it up from the
  extension), but only for `video/*`, `audio/*` and `text/vtt`. Anything else
  is sent as `application/octet-stream` with `Content-Disposition: attachment`,
  and every response has `X-Content-Type-Options: nosniff`. Otherwise an
  `.html` or `.svg` file in a torrent would run script on our origin, where it
  could call the API.
- **Closing streams.** Each seek in a `<video>` aborts one request and starts
  another, and a stream left running keeps its pieces prioritised. The route
  copies the stream by hand rather than with `stream.pipeline()`, because
  `pipeline()` doesn't destroy WebTorrent's streams (they are `streamx`
  streams, not Node ones) when the response closes. It destroys the stream
  when the response closes, writes no more than the range (WebTorrent reads
  `end: 0` as "to the end of the file", so `bytes=0-0` would otherwise get the
  whole file), and drops the connection if the stream stops short, for
  example when the torrent is removed mid-stream, so the browser sees an error
  rather than a body that is silently cut short.

**Which parts are on disk.** Step 3.8 added
`GET /api/torrents/:infoHash/files/:index/pieces` (`filePieces()` in
`server/file-pieces.ts`), for the seek bar's pieces map (3.9). It answers
`{ length, done, segments }`: the file's pieces, from `file.offset` and
`torrent.pieceLength`, are split into at most 200 equal segments, and each
segment is the share of its pieces that `torrent.bitfield` marks verified,
0 to 1. A piece at either end that the file shares with its neighbours counts
like the others. A finished file is all ones without reading the bitfield; an
empty file has no segments. The same `409`/`404`/`400` as the stream route
apply, the answer has `Cache-Control: no-store`, and reading it selects
nothing. It is not on the event stream (Decision #21), which every tab gets
once a second: only an open player needs it, so the player polls it, about
every 2 seconds, and stops when `done` is true. Media folder files (5.3) are
always complete, so there is no route for them: a player shows their bar as
fully downloaded.

WebTorrent also has `client.createServer()`, which serves files over HTTP on
its own port. The Express route is used instead: one port, our own 404s, and
it can be tested with supertest.

**Keeping the Mac awake.** A Mac that goes to sleep mid-film stops the
stream on the TV. Started with `npm run start:keep-alive` (`KEEP_AWAKE=1`)
on macOS, `KeepAwake` (`server/keep-awake.ts`) runs the
built-in `caffeinate -i -w <server pid>` while someone is watching, and stops
it afterwards:

- **Watching** is a `GET` of either stream route (a torrent's file or a media
  folder file), which is what the page, `/tv.m3u` and DLNA all play from. A
  middleware in `createApp()` counts each one until its response closes, and
  every 30 seconds reads how many bytes it has sent (the socket's
  `bytesWritten` since the request began). `HEAD`, subtitles and the page
  don't count.
- **Grace period.** Sleep stays blocked until nothing has been sent for 10
  minutes. Players read in bursts and reconnect to seek, and a paused one
  keeps its connection but stops reading, so a pause longer than that lets
  the Mac sleep as usual. Torrents that download with nobody watching don't
  keep it awake.
- **What it blocks.** `-i` stops idle sleep only: the display still sleeps,
  and closing the lid or choosing Sleep still sleeps the Mac. `-w` ends
  `caffeinate` when the server exits, even after a crash or `kill -9`, and
  shutting down stops it at once. If `caffeinate` can't run, that is logged
  once and nothing else changes.
- **Elsewhere.** Off on Linux, Windows and in Docker, where an always-on box
  isn't expected to sleep. Plain `npm start` leaves a Mac's sleep alone.
- **Asleep already.** A Mac that is asleep doesn't answer, so a TV can't find
  or start a stream until someone wakes it. It only stops the Mac falling
  asleep during one.

### Buffer health

Step 3.5 checked how playback behaves when peers slow down, against a local
seeder whose upload limit was changed during playback (TESTING.md, Manual
testing), and added what the player shows about it.

- **Pre-fetching.** Two things read ahead of the playhead. Chromium keeps
  about 20 to 30 s buffered and then stops reading the range request, so the
  read stream only asks for pieces as playback goes on. Because the played
  video is selected (Decision #18), WebTorrent also downloads the rest of the
  file in order in the background, so the copy on disk runs ahead of the
  browser's buffer: 30 s into a 240 s clip at about 2.4x its bitrate, 76 s of
  it was on disk. When the speed dropped below the bitrate, playback carried
  on from disk for another minute before the browser's buffer started to
  shrink. No custom pre-fetching is needed.
- **When the speed drops.** The buffer drains, the browser fires `waiting`
  and the status line shows Buffering, then "Waiting for data from peers"
  (3.4). With some data still arriving, Chromium plays in short bursts as it
  arrives. When the speed comes back, it plays again within a second.
- **What the player shows.** The stats line adds "N s buffered" (the range
  around the playhead in `video.buffered`). A warning line, its own
  `role=status` so it is announced once, appears when the download is slower
  than the video's average bitrate (file size over duration) and less than
  10 s is buffered, for at least 3 s, so a download ramping up when playback
  starts doesn't flash it. It goes once 30 s are buffered, the speed catches
  up, the buffer reaches the end of the video, or every selected file is
  downloaded. It isn't judged before the video first plays, or while an
  error is up. In the check it appeared 13 to 15 s before the first stall.
  The bitrate is an average, so a variable-bitrate video can stall a little
  earlier or later than it predicts. The data on disk ahead of the browser's
  buffer isn't counted; while there is some, the browser refills from it and
  the buffer doesn't fall below 10 s.
- **A peer that sends nothing.** With the only peer's upload at 0 for 30 s,
  WebTorrent dropped the connection and didn't dial it again, since a
  magnet's `x.pe=` peers are only added once. In a real swarm the DHT and
  trackers find peers again; a torrent with a single known peer stays at 0
  peers until it is removed and added again.

### Player controls

Step 3.6 replaced the native `<video>` controls with our own (Decision #31),
so step 3.9 can draw the downloaded pieces on the seek bar.

- **What they are.** `PlayerControls` (`client/src/ui/player-controls.tsx`)
  is plain data in, elements out: a Play/Pause button, a Mute button, a seek
  `<input type=range>` (`step=any`, its `aria-valuetext` "1:05 of 45:00"), a
  volume range, the time, the subtitles and speed menus, picture-in-picture
  and a Full screen button. Native buttons and ranges, so keyboards, screen
  readers and touch work as they do on any page. `useVideoControls()`
  (`client/src/ui/use-video-controls.ts`) reads the `<video>`'s events into
  that data and does what the buttons ask. A click on the video plays or
  pauses it; a double click goes full screen.
- **Narrow screens.** The time sits above the seek bar. On a touch screen
  (`pointer: coarse`) the volume bar is left out, since the device's buttons
  set the volume, as with the native controls there. The buttons shrink to
  three quarters of their size before anything leaves the video, so all of
  them fit across a phone held upright.
- **Keyboard.** While the player shows, page-wide: Space or K plays and
  pauses, Left/Right seek 5 s, J/L 10 s, Up/Down change the volume, M mutes,
  F goes full screen, C cycles the subtitles, `>`/`<` change the speed, Home/End and 0 to 9 jump to the
  start, end or a tenth of the way. On the seek bar the arrows seek 5 s and
  Page Up/Down 10 s; the volume bar keeps its own arrows. Keys are left alone
  in text fields, selects, dialogs (the Help guide) and the open menus, and Space and Enter
  on a focused button or link press it.
- **Hiding.** While the video plays, the controls fade 3 s after the pointer
  last moved over it, along with the pointer, and come back on a move, a key
  or a pause. They stay up while the keyboard focus is on one of them.
- **Full screen** is the page's `.player` element, not the `<video>`: the
  play-next countdown and the status lines show over the video, and since
  that element stays while one episode gives way to the next (3.15), the next
  episode opens full screen too. Where the page can't go full screen (iPhone)
  the button calls `video.webkitEnterFullscreen()`, the system player, which
  keeps the subtitles. Where neither works the button is left out.
- **The way back.** "Use the browser's controls" under the player brings
  back the native ones (and turns our keyboard shortcuts off); the choice is
  kept in `localStorage` (`stream.nativeControls`). It stays until step
  3.10's parity check passes.
- **Menus** (step 3.7, `client/src/ui/player-menu.tsx`): Subtitles (Off and
  each track) and Speed (0.5x to 2x) are menu buttons in the WAI-ARIA
  pattern: the menu opens on the checked item, Up/Down, Home and End move,
  Enter or Space picks, Escape closes and focus goes back to the button. The
  subtitles picked are remembered by label for the rest of the page's life,
  so the next episode shows the same language. `>` and `<` step the speed.
  Cues still render natively without the `controls` attribute.
- **Picture-in-picture** has a button only where
  `document.pictureInPictureEnabled` (not Firefox, which has its own
  overlay toggle).
- **Media Session** (3.7): the title, play, pause, seek forward and back and
  seek-to go to `navigator.mediaSession`, with the position, so media keys,
  headsets and a phone's lock screen control the video. Cleared when the
  player closes.
- **Pieces map** (step 3.9, Feature Idea F01): the seek bar's track shows
  what is played (accent), buffered by the browser (`video.buffered`), on
  the server's disk (3.8's segments, only those fully verified) and missing.
  The first three are full height over a thin track for what is missing, so
  height tells missing from downloaded as well as colour. The player asks
  `GET .../files/:index/pieces` once on opening and then every 2 s while the
  page is visible, and stops when the file is all on disk or the player
  closes. A media folder video (5.3) is drawn as all there, without asking.
  Bytes map to time linearly, so with a variable bitrate the map is
  approximate, and an MP4 whose index is at the end shows a block there.
  Screen readers get the same through `aria-describedby` on the seek bar,
  "Downloaded: 0:00 to 12:30 and 40:00 to 45:00" (`client/src/pieces-map.ts`),
  read with the bar rather than announced as it changes.

### Watching on a TV

Step 3.11, for a Fire Stick or any TV with VLC, which has no Chromecast or
AirPlay for a Cast button (Feature Idea F04) to find. VLC can already open a
stream URL, but typing one with a remote isn't practical, so `GET /tv.m3u`
(`server/tv-playlist.ts`) is one short address to save in VLC once
(Decision #32):

- **Playlist.** An extended M3U with an `#EXTINF` title per video: every
  video of every torrent whose file list is known, samples left out, in the
  order the page lists them. A torrent with one video is named after the
  torrent; with several (a season), each is named after its file. VLC
  fetches it each time it is opened (`Cache-Control: no-store`), so new
  torrents appear without saving it again. Videos browsers can't play are
  listed too, since VLC plays most of them.
- **Addresses.** Every URL is absolute. The host comes from the request's
  `Host` header, which is the address the TV used to fetch the playlist, so
  it works for any LAN address or a `.local` name. When that is `localhost`
  or a loopback address, as when the page is opened on the server itself,
  the LAN addresses from `server/network.ts` are used with the port the
  request reached, so in development the URLs point at Express rather than
  Vite. `GET /api/tv` gives the same addresses for the **Watch on TV**
  section of the settings page.
- **Playing.** The URLs are the 3.2 stream route with `?play`, which also
  does what Play in the page does for a video: selects it so the rest
  downloads in the background (Decision #18) and resumes a paused torrent.
  Both are idempotent, so each Range request of a seek repeats them
  harmlessly. A `HEAD` request doesn't.
- **No subtitles.** Checked with VLC 3.0.20: a playlist's
  `#EXTVLCOPT:sub-file=` is read as a local path, so an `http://` subtitles
  URL fails to open, and `#EXTVLCOPT:input-slave=` is refused as an unsafe
  option. VLC for Android uses the same core. Subtitles on the TV would need
  them muxed into the stream with ffmpeg (4.4). The DLNA server (3.12, below)
  can carry them.

### Browsing in VLC (DLNA)

Step 3.12 (Decision #37). The 3.11 playlist is one flat list and needs an
address typed in once. VLC's **Browse > Local network** finds UPnP media
servers by itself, so the server is one, and each torrent shows as a folder.
Written by hand on Express and `node:dgram` (`server/dlna.ts`,
`server/ssdp.ts`) rather than with a library: browsing needs only a small
part of UPnP, and it adds no dependency. VLC 3's `upnp` module
(`modules/services_discovery/upnp.cpp`) was read to see what it needs.

- **Discovery (SSDP).** `SsdpServer` binds UDP `1900` (with `reuseAddr`, so
  another media server on the machine can share it), joins the multicast
  group `239.255.255.250` on each LAN interface, and multicasts `NOTIFY
  ssdp:alive` for the root device, its UDN, `MediaServer:1`,
  `ContentDirectory:1` and `ConnectionManager:1` at startup and every 10
  minutes (`max-age` 1800), twice each since UDP can drop one. It answers an
  `M-SEARCH` for any of those, or `ssdp:all`, within a second, with a
  `LOCATION` on the interface the search came in on. Shutdown sends
  `ssdp:byebye`, so VLC drops the server at once. If the port can't be bound
  the server logs `DLNA off` and runs on.
- **Description.** `GET /dlna/device.xml` names the server "stream on" and the
  host name, with a UDN derived from the host name and HTTP port, so it
  stays the same across restarts: VLC ignores a second server with a UDN it
  already lists, and a player that remembers a server finds it again. The two
  services' SCPDs are fixed XML.
- **Browse.** `POST /dlna/control/ContentDirectory` handles the SOAP actions
  players use: `Browse`, `GetSystemUpdateID`, `GetSearchCapabilities` and
  `GetSortCapabilities`. ObjectID `0` is the root, holding one
  `storageFolder` per torrent that has a video to list; a folder's ID is the
  info hash and holds its videos (`<infoHash>/<index>`), in the same order as
  the playlist with samples left out (`tvVideos()` in
  `server/tv-playlist.ts`). Each video's resource is the 3.11 stream URL with
  `?play` on the host the player used, with `protocolInfo`
  `http-get:*:<type>:DLNA.ORG_OP=01` (byte seeking). VLC only lists a video
  whose type starts with `video/`, so a container the MIME table doesn't know
  gets `video/x-<extension>`. `StartingIndex` and `RequestedCount` page the
  children; sort and search aren't supported. `SystemUpdateID` goes up when
  the folders or their videos change. The arguments are read with a small
  regular expression, since they are flat text elements, so there is no XML
  parser to configure; everything written out is escaped, and characters XML
  can't hold are dropped from torrent and file names.
- **Subtitles.** Unlike a playlist, a DIDL-Lite item can carry them: each
  matching subtitle (Decision #20) is a second `res` with `text/vtt`, the
  3.4 WebVTT route, and the first is also `sec:CaptionInfoEx` for Samsung
  TVs. VLC 3.0.20 adds each as a subtitle track, off until picked in its
  subtitles menu.
- **ConnectionManager** answers `GetProtocolInfo` and reports no
  connections. `SUBSCRIBE` to either service gets a SID but no events are
  sent: VLC doesn't subscribe, and players browse again when a folder opens.
- **On and off.** A setting, `dlnaOn` in `.settings.json` (Decision #36's
  store), with a switch in Watch on TV; `DLNA=0` only makes it start off.
  `start.ts` listens for setting changes (`SettingsStore.onChange()`) and
  starts or stops `SsdpServer`, one change at a time: stopping sends
  `ssdp:byebye` so VLC drops the server at once, and starting joins the group
  on a new socket. While it is off the `/dlna` routes answer 404. A `HOST`
  other than `0.0.0.0` or one of the LAN addresses leaves DLNA out entirely
  (no switch), since players couldn't reach the HTTP port. With `HOST` set to
  a LAN address, SSDP only uses that interface.
- **Not done.** No `contentFeatures.dlna.org` headers on the stream route,
  which strict DLNA TVs ask for, and no icon or durations. VLC needs neither.

### Marking files for a Roku

Step 4.2c (Decision #41). Roku Media Player finds the server over DLNA like
VLC does, but it has no VLC to fall back on, and its own "Supported files"
screen lists only H.264 or H.262 (MPEG-2) video in MKV, MOV or MP4, VP9 in
MKV, and AAC, MP3, WAV, AIFF, FLAC, WMA or Ogg audio. An HEVC (x265) MKV
doesn't play there. Converting while playing was tried by hand and set aside:
a Mac converted 1080p HEVC to H.264 at about half real time.

- **The verdict** (`server/roku.ts`) is a list of short labels such as
  `HEVC video` or `DTS audio`, empty when the file should play.
  `rokuIssuesFromName()` reads the release tags in the file's path, folders
  included (HEVC, x265, H.265, AV1, XviD, 10-bit, DTS, TrueHD, DD5.1, DDP,
  AC3, E-AC-3), plus any container other than MKV, MOV or MP4. It works
  before any data is on disk. `rokuIssuesFromStreams()` judges ffprobe's
  streams instead: the first video stream that isn't cover art, and the audio
  track a Roku starts with (the default one, or else the first).
- **ffprobe** (`server/codec-probe.ts`) stays optional (Decision #17). Only a
  complete file is probed, from disk (`file:` prefix, so a name can't read as
  an option), one at a time, in the background; the answer is kept while the
  server runs and then replaces the name's guess. If ffprobe isn't installed
  it says so once and the names decide. The Docker image has no ffprobe, so
  there the names decide.
- **Where it shows.** Every video in `GET /api/torrents/:infoHash` has a
  `roku` list, shown as a "Not for Roku (HEVC video)" tag in the page's file
  list. In DLNA only a Roku sees it, as "(may not play: HEVC video)" after the
  title, because VLC on a Fire Stick plays these files. A Roku is told apart
  by `Roku` in its User-Agent (`Roku/DVP-...`), the way Universal Media Server
  recognises one.

### Looking inside a new torrent

Step 4.6 (Decision #43). Seconds after a torrent is added, its row in the
page says what it holds: picture size, codecs, running time, and audio and
subtitle languages, with a warning only for problems that are certain.

- **From the file list** (`server/file-warnings.ts`), known with the
  metadata, before anything downloads: a program named like a video
  (`Film.mkv.exe`), a program named as a codec or player installer, any other
  program (`.exe`, `.scr`, `.bat`, `.lnk`, `.dmg` and the like), archives
  with no video, and a torrent whose every video is a sample. A torrent with
  no video at all (music, an ISO) gets a plain note, not a warning. Nothing
  that is only a hint, such as a low bitrate, is judged: a warning that turns
  out wrong teaches people to skip them.
- **From the video's header** (`server/media-header.ts`): MKV and WebM keep
  their track list and running time at the start; MP4 and MOV keep theirs
  (`moov`) at the start or the end. Reads are made in 64 KiB blocks through
  WebTorrent's read streams, so only those pieces are fetched first, as when
  playing; an MP4 with its index at the end costs one more read there. The
  answer is in ffprobe's names and shapes (`ProbedStream`), and
  `server/media-header.test.ts` checks it against ffprobe on files ffmpeg
  makes, so the page and the Roku marks can't describe one file in two ways.
- **When it runs** (`server/torrent-inspect.ts`): the main video only, when
  the summary is built (every second, so lookups are cheap and start the read
  in the background), not while the torrent is still checking its data. A
  paused torrent is read only from pieces already on disk (a range with any
  piece missing is refused before a stream opens, so nothing is fetched), and
  read again once it is resumed. A read that takes over 60 seconds gives up with "Couldn't check the
  video yet", never a warning, and is tried again after 10 minutes, or at
  once when the file is complete. Other containers (AVI, TS, ...) are filled
  in from ffprobe once complete, when it is installed.
- **Roku marks.** The `CodecProbe` keeps what a header said, and uses it for
  the Roku marks until ffprobe has read the whole file (Decision #41), so an
  HEVC file with no tag in its name is marked within seconds of being added.
- **Where it shows.** `inspection` on every torrent summary (list and event
  stream). A closed tile stays small: one line of facts (picture, codec,
  running time), cut with an ellipsis, and a few words per warning. Its "…"
  button, like the name, opens the tile, which then shows the full warnings,
  the sound and subtitle tracks and the file list. The tile's ▸ arrow is gone,
  so "…" is the one cue that there is more. Drawn by `TorrentInside` and
  `TorrentInsideDetails`; the words come from `client/src/inside.ts`.
  Subtitles inside a file are listed with a note that they show in VLC, not
  in the browser.

### Finding the server by name (mDNS)

Step 5.2 (Decision #40). So nobody has to look up the machine's IP address,
the server answers multicast DNS lookups of `stream.local`, the way a Mac
answers for its own `<name>.local`. `MdnsResponder` (`server/mdns.ts`) is
hand-written on `node:dgram`, like SSDP; `dns-packet` only reads and writes
the DNS messages.

- **Socket.** UDP `5353` with `reuseAddr`, which macOS's own `mDNSResponder`
  and Linux's Avahi also hold, joined to `224.0.0.251` on each LAN interface
  (`lanInterfaces()`, or only `HOST`'s). Packets go out with an IP TTL of
  255, as RFC 6762 asks; receivers on the link don't check it, and routers
  never forward `224.0.0.251`.
- **Claiming the name.** At start it asks for `stream.local` twice, 250 ms
  apart, and waits 750 ms in all. If another device answers (a second copy of
  stream on the network), it tries `stream-2.local` and so on up to
  `stream-9.local`. Then it announces the name's address on each interface
  twice, a second apart. Shutting down sends the same records with TTL 0, so
  devices forget the name at once. It doesn't defend the name against a
  device that claims it later.
- **Answers.** A query for the name's `A` or `ANY` record, from an address on
  one of the LAN networks, gets that network's interface address (TTL 120 s)
  plus an `NSEC` record saying there is no IPv6 address, so a phone doesn't
  wait for an `AAAA` answer. Queries from port 5353 (a device's own resolver)
  are answered to the group; one-shot queries from any other port get a
  direct answer echoing their id and question (TTL 10 s). Anything else is
  ignored: other names, other networks (logged once per address), and
  service discovery (`_http._tcp`), which nothing here needs.
- **Failures.** A port that can't be bound only turns the name off. A failed
  send is logged once, with the macOS Local Network hint from DLNA
  (`EHOSTUNREACH`; see Bugs B02).
- **QR code.** `qrCode()` (`server/qr-code.ts`, `uqr`) prints the first LAN
  URL as Unicode half blocks. It uses the IP address, not the name, because
  not every phone resolves `.local`. On a terminal it is painted white on
  black so it reads the right way round on light and dark themes; in logs
  (Docker) it is plain text, inverted on a light background, which phone
  cameras still read.
- **Docker.** Like DLNA, it needs host networking (`compose.yaml`, step 5.1):
  Docker's bridge doesn't forward multicast.

### Seeding

While a torrent is in the client, it uploads pieces to other peers. That is
how BitTorrent works, but it means the server distributes whatever it
downloads. Only use content you have the right to share, and remove torrents
when they're no longer being watched.

### Running in Docker

Step 5.1, Decision #39. The TV routes (the playlist and DLNA) only work while
the server runs, so it is packaged to run on an always-on box:

- `Dockerfile` has two stages on the same Debian release. The build stage is
  the full `node:24-bookworm` image, which already has the C++ toolchain and
  Python node-gyp needs, so `npm ci` can compile `utp-native` on ARM, where it
  has no prebuilt binary (Decision #10); `node-datachannel` downloads its
  prebuilt one for amd64 and arm64. It builds the page into `public/` and
  prunes the dev dependencies. The runtime stage, `node:24-bookworm-slim`,
  only gets `node_modules`, `server/`, `public/` and `package.json`.
- It runs `node --import tsx server/index.ts` directly, not `npm start`, which
  would rebuild the page on every start. Node is PID 1 (the image's
  entrypoint `exec`s it), so `docker stop`'s `SIGTERM` reaches the shutdown
  handler: the client stops announcing and the downloads are kept.
- It runs as the image's `node` user (uid 1000), never root. `DOWNLOAD_DIR`
  is `/downloads`, a volume owned by that user, holding the downloads,
  `.torrents` and `.settings.json`.
- The health check is `GET /api/client` with Node's `fetch`, as the slim
  image has no `curl`.
- `compose.yaml` uses host networking. SSDP (DLNA) and LSD are multicast,
  which Docker's bridge network doesn't forward, and inside a bridge the
  server only sees the container's own address, so `lanAddresses()` (and the
  startup log, `/api/tv` and the DLNA LAN check) would be wrong. With host
  networking the container also has the box's host name, so the DLNA name
  (`stream on <host>`) and its UUID stay the same across new images.
  The mDNS responder for `stream.local` (#40) needs it for the same reason.
  `compose.bridge.yaml` is the fallback for Docker Desktop, with `DLNA=0` and
  `MDNS=0`.
- The image is built where it runs (`docker compose up -d --build`), so it
  is whatever architecture the box is. Nothing is published for now (owner,
  27 Dec 26); publishing amd64 and arm64 images to GitHub Container Registry
  from `main` is a later step (5.1a), so a Pi can pull instead of compiling.

### Your own media folder

Step 5.3, Decision #42. `MEDIA_DIR` names a folder of videos the user
already has, streamed next to the torrents (`server/media-folder.ts`):

- **Only ever read.** Nothing opens its files for writing or deletes them.
  The folder may not be inside `DOWNLOAD_DIR` or contain it, or the leftovers
  list (#38) could offer its files for deleting; the startup check turns it
  off and says why. The disk limit only counts torrents, so it never touches
  it either. In Docker it is mounted `:ro` as well.
- **Rescanned when asked, not watched.** A scan is reused for 30 seconds, so a
  copied-in file shows up within that, without a file watcher (which misses
  changes on network shares and costs a watch per folder). A scan lists
  videos and subtitles, skips hidden files and folders, and stops at 20,000
  files.
- **Nothing outside it is served.** Symbolic links are skipped, and a file is
  only addressed by an id from the scan (the start of a SHA-1 of its path), so
  no path from a request reaches the file system. The id stays the same while
  the file stays put, across rescans and restarts, so a player's address keeps
  working.
- **Grouped like torrents.** Each top-level folder, and the loose files at the
  top, goes through `selectMedia()` like a torrent's files: videos in episode
  then path order, samples spotted and left off the TV lists, subtitles
  matched by name within the group (#20).
- **The same routes underneath.** `file-stream.ts` and `subtitles.ts` take any
  file with a `createReadStream({start, end})`, so `fs` streams answer Range
  requests exactly like WebTorrent's. The page lists the folder under the
  torrents and plays a video at `#play/media/<id>`; `/tv.m3u` lists it after
  the torrents; DLNA shows a **Media folder** container after the torrent
  folders (ObjectID `media`, videos `media/<id>`). Roku marks (#41) come from
  ffprobe, as the files are complete.
- **Set by an environment variable only**, not on the Settings page: the
  folder is fixed by how the server or its container was started, and a page
  that could point the server at any folder would be a way to read any file
  it can.

### Searching for torrents

Milestone M7 (Decisions #44 to #49) puts one Search page in stream. Step 6.1
built the server side: `server/prowlarr.ts` talks to the Prowlarr that
stream runs on `127.0.0.1` (step 6.2, below), `server/search.ts` asks every
source at once, and `server/search-api.ts` answers `GET /api/search` and
`POST /api/search/add`. 6.1a added the Internet Archive, 6.3 the page and
6.4 the Settings section. How to use it is in the
[README](README.md#finding-torrents-with-search).

```
#search page ── GET /api/search ──▶ search.ts ──┬─▶ Prowlarr source ── /api/v1/search ─▶ Prowlarr ─▶ ticked sites
             ◀── results with ids ──            └─▶ Internet Archive ── advancedsearch.php ─▶ archive.org
Add ── POST /api/search/add {id} ──▶ magnet or .torrent from that source only ──▶ torrentsRouter().add
#settings ── /api/settings (searchOn, archiveOn), /api/prowlarr/indexers ──▶ prowlarr-runner.ts, indexers.ts
```

Only the Prowlarr in `DOWNLOAD_DIR/.prowlarr` is used, never one the user
already runs (out of scope for M7, since the owner runs none), and nothing
on the page can point the server at another address (#45).

- **Sources.** A `SearchSource` has a name, says why it can't search now
  (`unavailable()`, e.g. "Search is off. Turn it on in Settings"), and
  searches. Each is given 15 seconds; one that fails or is late is listed in
  `errors` and the others' results still show. Prowlarr is off until
  `searchOn` is on and it is running; the Internet Archive (6.1a) follows
  `archiveOn`, on by default. `GET /api/search` answers `503` with the
  reasons only when every source is off, for example with search off and
  the Internet Archive switched off too.
- **The page (6.3).** `#search` is built for a phone held upright, since
  the TV has no keyboard. A result tile is as small as a closed torrent
  tile (4.6): the name on two lines at most, one line of size, seeds, age
  and indexer, tags for the picture size and "Not for Roku", and "…" for
  the counts, date, source and Roku reasons. Each result carries `roku`,
  the 4.2c name guess (`rokuIssuesFromTitle()`, tags only, since a title
  names no file type). A result with no seeders is greyed; one already in
  the list, from `added` or the live list since, says "In your list"
  instead of Add. A `503` shows its reason with a link to Settings; a
  source's own error shows above the others' results. After Add the page
  goes to the list, where 4.6 shows what is inside.
- **One Prowlarr request per search.** `GET /api/v1/search` asks every
  indexer enabled in Prowlarr and answers one JSON list. `kind` maps to
  Prowlarr's `type` (`search`, `movie` with category 2000, `tvsearch` with
  5000); a season and episode go into the query as Prowlarr's
  `{season:N}` and `{episode:N}` tokens, and braces the user typed are
  removed so they can't add tokens of their own. The API key goes in the
  `X-Api-Key` header, not the URL.
- **Results by id (#46).** Each result gets a random 96-bit id and is kept
  in memory for 30 minutes (at most 5,000 results, oldest dropped first).
  The page only sees the title, size, seeders, leechers, date, source,
  indexer and info hash. Prowlarr's links, which carry its API key, stay on
  the server. Results with the same info hash from several indexers are
  merged into the best seeded. `added` is matched by info hash against the
  torrent list, including failed torrents.
- **Adding.** `POST /api/search/add` takes only an id. For a Prowlarr result
  the server uses, in order: a `magnet:` in `magnetUrl` or `guid` (TorrentsCSV
  sends it in `guid`), then Prowlarr's own `magnetUrl` or `downloadUrl` when
  it is on Prowlarr's address, following a redirect only to a `magnet:` and
  reading a `.torrent` body only up to 10 MiB, then a magnet built from the
  info hash. It then goes through the same add path as `POST /api/torrents`
  (`torrentsRouter().add`): `filterSources()` (#11), the duplicate check,
  the disk limit and saving for a restart. In the 6.0 trial every Prowlarr
  link answered `301` to a magnet.
- **The Internet Archive (6.1a, `server/internet-archive.ts`).** stream
  asks archive.org's public search API itself, because archive.org answered
  Prowlarr's user agent with `429` or stalled in the 6.0 trial. One
  `advancedsearch.php` request per search, with stream's own user agent:
  the words go in `title:(...)`, joined with `AND`, lower-cased and with
  Lucene's special characters removed so they can't change the query, plus
  `mediatype:(movies)` and `format:("Archive BitTorrent")`, most downloaded
  first, 50 rows. Season and episode aren't used, as archive.org doesn't
  record them. Results have no seeder count and say `webSeeded: true`
  instead: archive.org's torrents download from its own web seeds. Adding
  fetches `https://archive.org/download/<id>/<id>_archive.torrent`, where
  `<id>` must look like an item name, and follows at most 3 redirects, each
  only to `https` on `archive.org` or a `*.archive.org` data node, reading
  up to 10 MiB. There is no magnet fallback, since a magnet from the info
  hash would have neither the web seeds nor peers. Its web seeds then pass
  `filterSources()` (#11) as public hosts. An item keeps the original and
  archive.org's derived copies (an h.264 `.mp4`, a 512kb `.mp4`, an `.ogv`)
  side by side, and `selectMedia()` picks among them as for any torrent
  (#19). On the items recorded in `test/fixtures/internet-archive`, the
  h.264 copy of an MPEG-2 original is over a third of its size, so it is
  main-sized and plays in the browser first, while the 512kb and `.ogv`
  copies count as extras. Several originals in one item (cuts of a film)
  are all main-sized, and the first in path order plays.

### Running Prowlarr (step 6.2)

`server/prowlarr-runner.ts` and `server/prowlarr-install.ts` run the
Prowlarr behind search while the `searchOn` setting is on (off by default,
`SEARCH=1` to start with it on), with the settings the 6.0 trial found
(Decisions #45, #47). Everything lives in `DOWNLOAD_DIR/.prowlarr`: `app/`
(the unpacked release), `data/` (Prowlarr's own data folder), `state.json`
(installed version, API key, last update check) and `running.json` (the PID).
Leftovers never lists the folder, and the disk limit doesn't count it, as it
only counts torrents.

- **Install and update.** On the first start, and at most once every 7 days,
  stream asks GitHub's releases API for Prowlarr's latest release and picks
  `Prowlarr.master.<version>.<osx|linux>-core-<x64|arm64>.tar.gz`. The
  download is followed only to `github.com` and GitHub's asset hosts, over
  https, up to 400 MB, and is used only if its sha256 matches the `digest`
  GitHub lists; a release with no digest is refused. It is unpacked with
  `tar` into `app.new` and swapped in while Prowlarr is stopped, so a failed
  update keeps the old build running. If GitHub doesn't answer, the
  installed build starts anyway.
- **Start.** `Prowlarr -nobrowser -data=<dir>` as a child process, on
  `127.0.0.1` port `9696` or the next free one (free means nothing answers
  on `127.0.0.1` or `::1` and it can be listened on at both `127.0.0.1` and
  the IPv6 wildcard, so a Prowlarr of the user's own on `[::]:9696` is seen),
  with
  `PROWLARR__AUTH__APIKEY` (32 hex characters stream generated once and keeps
  in `state.json`), `PROWLARR__AUTH__METHOD=Basic` and
  `PROWLARR__AUTH__REQUIRED=Enabled` (so `/initialize.json` doesn't hand out
  the key), and its updater off (`PROWLARR__UPDATE__MECHANISM=External`,
  `PROWLARR__UPDATE__AUTOMATICALLY=False`). It counts as running once
  `/ping` answers, within 60 seconds, and `/api/v1/system/status` doesn't
  refuse its key; until then search says "Search is starting". A refused key
  means another Prowlarr took the port, so stream stops its own and says the
  port is in use.
- **Download cut off.** A release download whose connection drops partway
  is tried 3 times in all; the log keeps the error's whole cause chain
  (fetch's own message is only "terminated").
- **Stop and crashes.** Turning search off or stopping stream sends
  `SIGTERM`, then `SIGKILL` after 5 seconds. If it dies on its own it is
  restarted up to 3 times (a run of 10 minutes starts a new count), then left
  stopped with its last line of output as the error, shown by
  `GET /api/prowlarr` and the search error. A stream killed with `kill -9`
  leaves Prowlarr running; the next start reads `running.json` and stops
  that PID first, but only if its command line has this `-data=` folder.
- **Where it can't run.** Windows and 32-bit machines have no build stream
  uses: search shows "Search isn't available on this computer". Docker is
  step 6.7.

### Search in Settings (step 6.4)

The Search section comes first on the `#settings` page, since the Search
page sends people there while search is off (`client/src/search-settings.tsx`).

- **Switches.** `searchOn` starts and stops Prowlarr (step 6.2). `archiveOn`
  (on by default, also in a settings file saved before it existed) turns the
  Internet Archive source on and off; it never needs Prowlarr. While
  Prowlarr downloads or starts, the page asks `GET /api/prowlarr` every 2 s.
  If Prowlarr runs but its sites can't be listed, the page says why above
  where the list goes and asks again every 10 s. The server's calls to
  Prowlarr that have no time limit of their own (listing sites, removing one)
  give up after 15 s, so a frozen Prowlarr shows that line instead of
  hanging; searches, adds and site tests keep their own longer limits.
- **Sites.** `server/indexers.ts` lists Prowlarr's
  `GET /api/v1/indexer/schema` entries that are `public`, `torrent` and have
  an address of their own, so private sites, Usenet and generic feeds such
  as "Torrent RSS Feed" (which need an address typed in, #45) are never
  offered. Prowlarr's own Internet Archive definition is left out too
  (6.1a replaces it). Ticking a site posts its schema to
  `/api/v1/indexer` with Prowlarr's first app profile; Prowlarr tests the
  site first and refuses one that doesn't answer, and stream shows its
  reason. A refusal for warnings only is sent again with `forceSave`.
  Unticking deletes the indexer. Each test result is kept in
  `.prowlarr/indexer-checks.json`, so a site found behind Cloudflare is
  shown as not supported after a restart too (#48). "Test ticked sites
  again" uses `/api/v1/indexer/testall`.
- **Choose sites (step 6.8).** Settings lists only the ticked sites, as
  about 85 made the page too long. **Choose sites** opens every site, with
  the filter box, in a native modal `<dialog>`: a pop-up on a computer and
  the whole screen on a touch screen (`pointer: coarse`, as for the
  player's volume, since a media query can't read the width tokens). A tick there is saved and tested at
  once, as in Settings, and **Done**, Escape or the backdrop closes it. The
  dialog is only on the page while open; it closes when the settings page
  is hidden (a modal left open there would leave the page inert) or when
  Prowlarr stops.
- **API.** `GET /api/prowlarr/indexers`, `PUT /api/prowlarr/indexers/:name`
  with `{"on": true|false}` (waits up to 110 s, as Prowlarr gives a site
  100 s), `POST /api/prowlarr/indexers/check`, and `DELETE /api/prowlarr`,
  which turns `searchOn` off and deletes `DOWNLOAD_DIR/.prowlarr`. Only a
  name from Prowlarr's schema is accepted, and nothing answered holds
  Prowlarr's key or address.
- **Tested** against a stand-in for Prowlarr's indexer API
  (`test/mocks/prowlarr-indexers.ts`) written from Prowlarr's source, not
  recorded; a real Prowlarr is first used in step 6.6.

### Posters for search results (step 6.9)

Decision #50. The Search page groups results by the film or show their name
is a version of, with one poster and clean title per group and the versions
underneath.

- **Reading the name.** `server/release-name.ts` `parseRelease()` reuses
  3.14's episode markers and release tags (`server/episodes.ts`): an
  `S01E02`, `1x02`, season or season range makes it a show (with any year
  at the end of the show's name taken off); otherwise the last year before
  the release tags makes it a film, so `2001 A Space Odyssey 1968` and
  `Blade Runner 2049 2017` read right. Site prefixes such as `[YTS.MX]` go.
  A name with neither a year nor a release tag is no film or show
  (`debian-12.1.0-amd64-DVD-1.iso`), except from the Internet Archive,
  whose titles are already a film's name. Each result carries it as `work`
  with a `key` (kind, title folded to lower case without accents or
  punctuation, and year) and a `titleKey` without the year.
- **Grouping** is on the page (`client/src/search-groups.ts`), in the order
  of each group's best result. Remakes stay apart by year; a name with no
  year joins the group of the same title when only one year was found.
  Three versions show, then **more versions**. Paging counts groups.
- **Lookups.** The page asks `GET /api/search/poster` for the groups on
  screen. `server/posters.ts` asks TMDB (`/3/search/movie` or
  `/3/search/tv`, the first answer, asked again without the year if the
  year finds nothing) when the owner has given a key, and TVmaze
  (`/search/shows`, the first that premiered in the year, else the best)
  for shows without one. Films without a key get no lookup and show their
  first letter. Only the cleaned title and year are sent. At most 4 lookups
  run at once (TVmaze allows 20 calls in 10 seconds), each with 8 seconds;
  the same title asked twice at once is asked once. Answers are kept in
  `DOWNLOAD_DIR/.posters/lookups.json` by database and key: found for 30
  days, not found for a day, failures not at all. A new key forgets TMDB's
  misses.
- **Images** are fetched by the server, only from `https://image.tmdb.org`
  and `https://static.tvmaze.com`, at most 2 MiB, JPEG, PNG or WebP, no
  redirects, and kept in `.posters/images` under an id from the address's
  hash. The page loads `/api/posters/images/:id`, which only serves ids
  from an answer, so the browser never contacts TMDB or TVmaze and the
  page can't make the server fetch a URL of its choosing (as #46).
- **The key** is typed into Settings (`PUT /api/posters/key`), checked with
  TMDB's `/3/authentication`, and saved in `.posters/tmdb-key` with mode
  `600`; `TMDB_KEY` is used when none is saved. An API Read Access Token
  goes in a Bearer header, a v3 API key in the query. No answer holds it.
  `postersOn` (default on) in `/api/settings` turns lookups off.
- **Tested** against stand-ins for TMDB and TVmaze written from their docs
  (`test/mocks/poster-databases.ts`): the cloud sandbox can reach neither,
  so step 6.9a checks the real ones on the owner's Mac.

### Network exposure

The server binds to `0.0.0.0`, so anyone on the LAN can add torrents and
fill the disk. That is acceptable for a home network; set `HOST=127.0.0.1`
to keep it to one machine. Never expose the HTTP port to the internet. Only
the peer port should be forwarded.

The peer port (`TORRENT_PORT`, TCP and uTP) and `DHT_PORT` always listen on
all interfaces (Decision #8). WebTorrent would also ask the router to forward
the peer port with UPnP/NAT-PMP; that is off unless `PORT_MAPPING=1`
(Decision #7).

The DLNA server (Decision #37) listens on UDP `1900` on all interfaces, as
SSDP requires, but only answers searches from addresses on one of the
machine's LAN networks, and only announces itself on those, with a multicast
TTL of 2. Its answers are a few hundred bytes, unicast to the asker. It
lists every torrent's videos to anyone on the LAN, which the page already
does. Never forward UDP `1900` on the router.

The mDNS responder (Decision #40) likewise listens on UDP `5353` on all
interfaces but only answers lookups of its own name from the LAN networks,
with the LAN address. Anyone on the network can learn the name and address,
which they could already find with a scan. `MDNS=0` turns it off.

In Docker with `compose.yaml` (host networking) all of this applies to the
box as is: the container's ports are the box's ports. With
`compose.bridge.yaml`, Docker publishes the HTTP port on all of the host's
interfaces; `HOST` inside the container can't narrow that, so bind the
published port instead (`127.0.0.1:1234:1234`) to keep it to one machine.

Search (milestone M7) adds no listening port on the LAN: Prowlarr binds to
`127.0.0.1` only, requires its API key, and the key stays in
`DOWNLOAD_DIR/.prowlarr/state.json`, never in an answer to the page (#45).
It does make the server reach out to more hosts: GitHub, to download and
update Prowlarr (only `github.com` and its asset hosts, checked against the
release's sha256); the sites ticked in Settings, which Prowlarr asks; and
archive.org for the Internet Archive. A result is added by an id the server
issued, so the page can't make the server fetch a URL of its choosing (#46);
an Internet Archive `.torrent` is fetched only from `*.archive.org` over
https. Posters (step 6.9, #50) send the cleaned film or show names from the
results, and their years, to TVmaze, and to TMDB once it has a key; the
server fetches the images itself from those two databases' image hosts
only, and the TMDB key stays in `DOWNLOAD_DIR/.posters`. Like the rest of the API, search has no authentication (#12): anyone
on the LAN can search, add results, tick sites and remove Prowlarr.

`/api/torrents` and `/api/settings` have no authentication (Decision #12),
so anyone on the LAN can also change or remove the disk limit. A torrent also makes
the server contact hosts its adder chose: trackers (`tr=`, `announce`), web
seeds (`ws=`, `as=`, `url-list`) and a magnet's `xs=` URL, which WebTorrent
fetches over HTTP to get metadata. Someone on the LAN could use that to make
the server send requests to other hosts, including ones on the LAN, so
`filterSources()` (`server/torrent-sources.ts`) cleans every parsed torrent
before `client.add()` (Decision #11):

- `xs=` is removed. Peers send the metadata anyway.
- Trackers must be `http`, `https`, `udp` or `wss` URLs, and web seeds `http`
  or `https`.
- Either is dropped if its host is `localhost` (or `*.localhost`) or a
  literal loopback, private, link-local or unspecified address, IPv4 or IPv6,
  including IPv4-mapped IPv6 and spellings such as `0x7f.1` or `2130706433`.
  `udp:` URLs are re-parsed as `http:` to get WHATWG URL's IPv4
  normalisation, which only applies to special schemes, because the system
  resolver would still read `0x7f.1` as `127.0.0.1`.
- What was dropped is logged.

Only literal addresses are caught. A hostname that resolves to a LAN
address, or a public URL that redirects to one, still passes; that is
accepted, as is the unauthenticated API. A magnet's `x.pe=` peer addresses
are kept: they let the adder make the server open a BitTorrent connection to
a host, which anyone can already do by announcing that address to the DHT.

## Decisions

These live in the Risks & Decisions tab of the
[project tracker](PROJECT_MANAGEMENT.md#where-things-live). When one is
decided, update the tab and summarise the outcome here, so the reason for the
design stays next to the code.

| # | Decision | Status | Outcome |
| - | -------- | ------ | ------- |
| 1 | Browser-side WebTorrent vs. a Node-side client streaming over HTTP | Decided | Node-side, so TCP, uTP and DHT peers are reachable as well as WebRTC. See [Why not in the browser](#why-not-in-the-browser) |
| 2 | Whether explicit sequential piece selection is needed | Decided | No. `webtorrent@3` defaults to the `sequential` strategy and `createReadStream` fetches the requested range first. 3.3 checks seeking and reopens this only if playback stalls |
| 3 | Whether to list `.mkv` and similar with a warning | Decided | Yes. 3.1 lists `.mkv`, `.avi`, `.mov` and other video files marked "may not play" next to `.mp4`/`.webm`. 4.2 shows the real playback error; 4.4 can remux |
| 4 | Chunk store / storage strategy | Decided | Default `fs-chunk-store` in `DOWNLOAD_DIR` (default `./downloads`). Removing a torrent deletes its files; the disk limit is a setting (#36). See [Storage](#storage) |
| 5 | Run the codec audit (4.1) early on test files | Decided | Yes. 4.1 now depends on 2.3 instead of 3.1, so test files are checked with `ffprobe` before playback work and 3.1's filter can use the results |
| 6 | Test environment limits | Decided | Unit tests use the shared fake and never join a real swarm; since 4.5 one Playwright test plays a video from a local seeder in Chromium ([TESTING.md](TESTING.md#end-to-end-test)); outside swarms, other browsers and TVs are checked by hand ([TESTING.md](TESTING.md#manual-testing)) |
| 7 | Keep WebTorrent's automatic UPnP/NAT-PMP port mapping? | Decided | Off by default: the client gets `natUpnp: false` and `natPmp: false`, and `PORT_MAPPING=1` turns both on. No silent router changes; users forward `TORRENT_PORT` by hand, documented in the README. Implemented in 2.6 |
| 8 | Peer port listens on all interfaces | Decided | Accepted. Peers must reach it, so `HOST` only limits the HTTP port. See [Network exposure](#network-exposure) |
| 9 | 2.1 not yet checked against a real swarm | Open | Checked in 2.6 on the owner's Mac: ordinary BitTorrent peers over TCP (once #25 was fixed) and the DHT alone. WebRTC peers, incoming peers with forwarded ports and a Raspberry Pi are deferred |
| 10 | Native modules without prebuilt binaries | Decided | Support Linux x64, macOS, Windows and Raspberry Pi. 2.6 adds a startup check: without `utp-native` the client logs that it is TCP-only; if `node-datachannel` fails to load it runs without WebRTC instead of crashing. The README lists the build tools needed on ARM |
| 11 | Torrents make the server contact hosts the adder chose | Decided | Strip a magnet's `xs=` URL before `client.add()`. Drop tracker and web seed URLs that aren't http(s)/udp/wss or whose host is localhost or a literal loopback, private, link-local or unspecified IP. Hostnames that resolve to LAN addresses still pass. Implemented in 2.6, before 2.5. See [Network exposure](#network-exposure) |
| 12 | No authentication on the torrent API | Decided | Accepted for a home LAN, as in [Network exposure](#network-exposure). Anyone on the LAN can add and remove torrents and change the settings; the disk limit (#36) caps disk use |
| 13 | Torrent list is in memory only | Decided | Restore on startup: save each torrent to `DOWNLOAD_DIR/.torrents/<infoHash>.torrent` (the magnet until metadata arrives), delete it on removal, re-add them all at startup, and list files no torrent owns for the user to delete (#38, not deleted automatically). Saving and restoring, with the selection and paused state, implemented in 4.3a (split from 4.3); shutdown no longer deletes downloads. See [Restoring torrents after a restart](#restoring-torrents-after-a-restart) |
| 14 | API input limits | Decided | Only v1 magnets (`urn:btih:`) and uploaded `.torrent` files up to 10 MiB. No v2-only magnets, no `.torrent` URLs, no multipart uploads. See [Adding torrents safely](#adding-torrents-safely) |
| 15 | Magnet metadata can stay pending forever | Decided | Show it, never give up automatically. A torrent with no connected peer after WebTorrent's 30-second `noPeers` check reports state `noPeers` and keeps searching; the user removes it. DHT and tracker lookups can take minutes and a rare torrent's seeder may come back later, and giving up would delete partial data. See [State and events](#state-and-events) |
| 16 | File paths from a hostile `.torrent` | Decided | Safe as is: `parse-torrent` joins each path from the root and strips it, so `../../etc/x` becomes `etc/x` and files stay inside `DOWNLOAD_DIR`. Checked in 2.3. See [Metadata](#metadata) |
| 17 | Media classification is by extension only | Decided | The browser decides: the player reports the `<video>` error with the file name and container (done in 4.2a). In 4.2b, if `ffprobe` is installed, the server will also probe codecs through the stream URL (only the header pieces are fetched) so the UI can warn before playing; it stays optional. Extension-only classification remains the first guess. 4.2c probes complete files from disk for the Roku marks; 4.2b can reuse that probe |
| 18 | Whole torrent is downloaded, not just the chosen file | Decided | Download the chosen video and its subtitles only: add torrents with `deselect: true`, then select `mainFile` and its subtitles; picking another video selects it too. Streaming still fetches any range played. Implemented in 3.3 |
| 19 | Main-file heuristics are unproven | Decided | Accepted for now: a sample is under 25% of the largest video, main-sized is at least a third. `.ts` (MPEG-TS) also matches TypeScript sources, and video inside `.rar`/`.zip` isn't found. Revisit after the manual tests with real torrents. See [Choosing the media file](#choosing-the-media-file) |
| 20 | Subtitles need work before playback | Decided | Serve `.vtt` as is and convert `.srt` to WebVTT on the server (UTF-8, falling back to Windows-1252). Match subtitles to a video by file name with an optional language code (`Sintel.en.srt` → `Sintel.mp4`, `en`). No `.ass`/`.ssa` or embedded MKV subtitles in M4. Implemented in 3.4: `GET .../files/:index/subtitles.vtt` (`server/subtitles.ts`) serves them, files above 2 MiB get `413`, and the player adds one `<track>` per match |
| 21 | Event stream connections per browser | Decided | One stream per page, closed while the tab is hidden and reopened when it is shown, so background tabs hold no connection; the server caps open streams at 32 (`503` above). HTTP/2 is ruled out because browsers only use it over HTTPS. Implemented in 2.5 |
| 22 | Failed torrents | Decided | Kept in memory with `state: 'error'` until deleted or re-added, at most 50, not restored after a restart. WebTorrent has already deleted their files, so a retry starts from zero. See [State and events](#state-and-events) |
| 23 | `seeding` needs every file | Decided | Progress and state follow the selection (#18): progress is computed from the selected files and `seeding` means every selected file is done, instead of `torrent.done`/`torrent.progress`, which count every file. Implemented in 3.3 |
| 24 | State timing | Decided | Accepted: a new torrent shows `connecting` for about 30 s before `noPeers` (WebTorrent's fixed check interval), and verifying existing data also shows as `connecting`; the UI can tell that apart with `hasMetadata && !ready` |
| 25 | Tracker peer addresses garbled by `bittorrent-tracker` | Decided | Found in the 2.6 real-swarm check. Worked around in our code: `addTorrent()` repairs the addresses before WebTorrent tries them. Remove once fixed upstream. See [Creating the client](#creating-the-client) |
| 26 | uTP is tried first and TCP only after about 41 s | Decided | Accepted: keep uTP on. It only slows peers down where UDP is blocked, and the DHT fails there too. Revisit (uTP off by default, `UTP=1` to turn it on, a startup warning when the DHT finds no nodes) if users report `noPeers` on such networks |
| 27 | UI design system and component library | Decided | Our own design system: design tokens as CSS custom properties (#29, #30) and components on native HTML, no component library. Plain TypeScript render functions until the UI passed about ten components; revisited 30 Oct 26 with twelve and the custom controls to come, and the owner chose Preact, the smallest step up. Moved in step 3.5a, before 3.6. See [Design system](#design-system) |
| 28 | DHT found no nodes on a host with IPv6 | Decided | Found when a trackerless magnet got no peers on the owner's Mac. `createTorrentClient()` makes DNS lookups prefer IPv4 for the whole process and bootstraps the DHT from a wider router list including `dht.libtorrent.org:25401`. Remove the DNS setting once `k-rpc-socket` looks up IPv4 itself. See [Creating the client](#creating-the-client) |
| 29 | Design tokens are not the only source of colours and sizes | Decided | Found in the 23 Oct 26 frontend review: `components.css` hard-coded ten colours, lengths and opacities. They are tokens now, and a test fails on any colour, length or opacity literal in `components.css`. Step 2.7. See [Design system](#design-system) |
| 30 | Dark mode can only follow the OS setting | Decided | `data-theme="light"` or `"dark"` on `<html>` forces a theme; without it `prefers-color-scheme` decides. Plain duplicated dark values rather than CSS `light-dark()`, which older TV browsers lack. Step 2.7 |
| 31 | Replace the native `<video>` controls with our own | Decided | Needed for Feature Idea F01's downloaded-pieces map: browsers don't let the native seek bar be styled or extended. Full parity with the native controls, native HTML first (`<button>`, `<input type=range>`), features a browser lacks hidden, iPhone fullscreen falls back to native controls. 3.10 checks parity on every target browser and screen reader, and a way back to native controls stays until then. Steps 3.6 to 3.10; 3.6 built the controls. See [Player controls](#player-controls) |
| 32 | How VLC on a TV finds the videos | Decided | `GET /tv.m3u`, an M3U playlist of every video (samples left out) with absolute stream URLs on the host the TV fetched it from, or the LAN address when that is `localhost`. URLs carry `?play`, which selects the video and resumes a paused torrent like Play in the page. No subtitles: VLC reads a playlist's `sub-file` as a local path and refuses `input-slave`. Step 3.11. See [Watching on a TV](#watching-on-a-tv) |
| 33 | What to build next, given the owner watches in VLC | Decided | The custom controls (3.6 to 3.10) and the pre-play codec warning (4.2b) only help in a browser, so they wait (Priority Low; #31 stands). Next: DLNA browsing (3.12), the disk limit (4.3), then M6, packaging and discovery (5.1, 5.2) |
| 34 | A dropped `x.pe` peer is never dialled again | Decided | Accepted: WebTorrent adds a magnet's `x.pe=` peers once, so a torrent whose only peer was dropped after 30 s of silence stays at 0 peers until it is added again. Only local test setups have a single `x.pe` peer as their only source; the DHT and trackers find peers again in a real swarm. See [Buffer health](#buffer-health) |
| 35 | Removing a torrent leaves its empty folder | Decided | Found in 4.3a: destroying the store deletes the files but not a multi-file torrent's top folder. Since 4.3, `DELETE` also removes the folders it leaves, only those with nothing left in them. See [Leftover files](#leftover-files) |
| 36 | Where the disk limit setting is kept, and what happens at the limit | Decided | One JSON file, `DOWNLOAD_DIR/.settings.json`, written atomically like `.torrents` and changed from the page through `/api/settings`; `DISK_LIMIT_GB` is only the default (owner, 30 Oct 26). At the limit, torrents still downloading pause (`diskFull`) and adding or resuming answers `507`; they resume once usage is below it (owner, 30 Oct 26). Step 4.3. See [Disk limit and settings](#disk-limit-and-settings) |
| 37 | DLNA server for browsing in VLC | Decided | Hand-written UPnP MediaServer on Express and `node:dgram`, on by default, with an on/off switch in Watch on TV saved as the `dlnaOn` setting (owner, 31 Oct 26; `DLNA=0` starts it off). Not available when `HOST` keeps the HTTP port local. One folder per torrent of its videos, same order as the playlist, with `?play` stream URLs and matching subtitles as `text/vtt` resources, which VLC lists as subtitle tracks. SSDP on UDP 1900 only answers and announces on LAN networks. The playlist stays as the fallback. Step 3.12. See [Browsing in VLC (DLNA)](#browsing-in-vlc-dlna) |
| 38 | Cleaning up files no torrent owns | Decided | Listed under Settings (`GET /api/leftovers`) with a Delete button per entry, never deleted automatically at startup, since `DOWNLOAD_DIR` may hold the user's own files (owner, 30 Oct 26). Nothing is listed while a torrent lacks its file list. Removing a multi-file torrent also removes its empty folders (#35). Step 4.3. See [Leftover files](#leftover-files) |
| 39 | How the server is packaged for an always-on box | Decided | A two-stage Docker image (`node:24-bookworm` to build, `-slim` to run, as the `node` user, `DOWNLOAD_DIR` a volume at `/downloads`, health check on `/api/client`) and a compose file with host networking, because DLNA and LSD multicast don't cross the bridge network; a bridge variant without DLNA for Docker Desktop. Built on the box with `docker compose up -d --build`; publishing images to GitHub Container Registry is a later step, 5.1a (owner, 27 Dec 26). Step 5.1. See [Running in Docker](#running-in-docker) |
| 40 | How other devices find the server without its IP address | Decided | mDNS: answer lookups of `stream.local` (or `stream-2.local` if taken) on UDP 5353, hand-written on `node:dgram` with `dns-packet` for the messages, only on LAN networks; on by default, `MDNS=0` turns it off. A QR code of the LAN IP address is printed at startup as the fallback for devices that can't resolve `.local`. Port stays 1234. See [Finding the server by name](#finding-the-server-by-name-mdns) |
| 41 | How to warn about files a Roku can't play | Decided | Mark them, don't convert them (converting live ran at about half real time on the owner's Mac). Guess from the file name, then use ffprobe's answer once the file is complete, if ffprobe is installed. Show it in the page for every video, and in DLNA only to a Roku (User-Agent), since VLC plays these files. See [Marking files for a Roku](#marking-files-for-a-roku) |
| 42 | Streaming a folder of the user's own videos | Decided | `MEDIA_DIR`, off when unset; read-only, never inside or around `DOWNLOAD_DIR`; rescanned when asked, at most every 30 seconds, rather than watched; symbolic links skipped and files addressed by an id from the scan; set only by the environment, not in Settings. Listed on the page, in `/tv.m3u` and as a DLNA folder. Step 5.3. See [Your own media folder](#your-own-media-folder) |
| 43 | How to read what's inside a torrent before it downloads | Decided | An own MKV/MP4 header reader in TypeScript, no new dependency, reading through WebTorrent's read streams (the first piece, and one near the end for an MP4 indexed there), answering in ffprobe's names so the Roku marks use it until ffprobe has read the whole file. Rejected: ffprobe on the stream URL (optional, and missing in Docker) and mediainfo.js (megabytes of WebAssembly). Warning colour only for what the file list makes certain; everything else plain facts, and "Couldn't check the video yet" after 60 seconds. Step 4.6. See [Looking inside a new torrent](#looking-inside-a-new-torrent) |
| 44 | Where torrent search results come from | Decided | Prowlarr, which stream downloads, starts, stops, updates and configures out of sight, with indexers chosen in stream's Settings and one Search page in stream as the only place to search (owner, 28 Dec 26). Prowlarr (GPL-3.0) runs as a separate program and none of its code or site definitions is copied in, so stream stays ISC. The Internet Archive is a source of stream's own (step 6.1a), because archive.org answers Prowlarr's requests with 429 or stalls them. Rejected: our own engine reading Jackett/Cardigann site definitions (10 to 15 days, then daily site upkeep). Milestone M7; the 6.0 trial is done, steps 6.1 to 6.4 built search and 6.5 documented it, and 6.6 checks it on the owner's devices. See [Searching for torrents](#searching-for-torrents) |
| 45 | How stream runs Prowlarr, and where its API key lives | Decided | Tried in the 6.0 trial on the owner's Intel Mac (Prowlarr 3.2.1). Downloaded only from Prowlarr's GitHub releases, checked against the release digest, into `DOWNLOAD_DIR/.prowlarr`, which Leftovers (#38) treats as ours and the disk limit (#36) doesn't count. Started as a child process, `Prowlarr -nobrowser -data=<dir>`, with `PROWLARR__SERVER__BINDADDRESS=127.0.0.1`, a key stream generates in `PROWLARR__AUTH__APIKEY`, and `PROWLARR__AUTH__METHOD=Basic` plus `PROWLARR__AUTH__REQUIRED=Enabled` (otherwise `/initialize.json` hands out the key). The key never reaches the page, and there is no setting for an indexer address |
| 46 | Adding a search result without the server fetching URLs the page chose | Decided | Keeps #11 and #14. The page sends only a result id the server issued. For a Prowlarr result the server follows Prowlarr's own link on 127.0.0.1 to the magnet, or builds one from the info hash; those links carry Prowlarr's key, so they stay on the server. For an Internet Archive result it fetches the item's `.torrent` from archive.org only, capped at 10 MiB |
| 47 | Prowlarr updating itself under stream | Decided | The 6.0 trial showed Prowlarr's updater stops every process named Prowlarr and restarts the new one detached from its parent. It is turned off (`PROWLARR__UPDATE__MECHANISM=External`, `PROWLARR__UPDATE__AUTOMATICALLY=False`); stream checks for a newer release when it starts, at most weekly, and swaps it in while Prowlarr is stopped |
| 48 | Public indexers behind Cloudflare | Decided | In the 6.0 trial 48 of Prowlarr's 85 public indexers answered and 21 were stopped by Cloudflare. M7 uses the ones that answer without a login or solver and lists the rest as not supported; no FlareSolverr for now |
| 49 | Search can't be tested end to end in the cloud | Decided | The sandbox's proxy refuses Prowlarr's release downloads and every indexer, as with real peers (#9). Step 6.0, a trial on the owner's Mac, ran first (28 Dec 26) and recorded real Prowlarr responses for the unit tests; 6.6 checks the whole flow on the Mac, phone and Fire Stick |
| 50 | Where search result posters and clean titles come from | Decided | TMDB for films and shows once the owner has given stream a free key (non-commercial use, with the credit "This product uses the TMDB API but is not endorsed or certified by TMDB." in Help and Settings), TVmaze for shows without a key (no key, CC BY-SA); films without a key are grouped with no poster. Only the cleaned title and year are sent, never the release name; answers and images are kept in `DOWNLOAD_DIR/.posters` and the images are served by stream. The key is typed into Settings or set with `TMDB_KEY`, checked with TMDB, and never sent to the page. Posters are on by default (the owner agreed to titles going to a film database, 29 Dec 26). Rejected: unofficial IMDb scrapers and other no-key film databases with no posters, a key shipped with stream. See [Posters for search results](#posters-for-search-results-step-69) |
