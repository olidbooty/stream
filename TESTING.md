# Testing

Tests run with [Vitest](https://vitest.dev), which reuses `vite.config.ts`.

```sh
npm test            # run once
npm run test:watch  # re-run on change
npm run coverage    # run with v8 coverage (report in coverage/)
```

## Layout and environments

Test files sit next to the code they cover and end in `.test.ts`, or
`.test.tsx` when they render Preact components with JSX.
`vitest.config.ts` splits them into two projects:

| Project  | Environment | Files                                      |
| -------- | ----------- | ------------------------------------------ |
| `server` | node        | `server/**/*.test.ts`                      |
| `client` | jsdom       | `client/**/*.test.{ts,tsx}`, `test/**/*.test.ts` |

## Server tests

`server/app.ts` exports `createApp()` without calling `listen()`. Drive it
with supertest and pass `staticDir` a fixture directory, so tests do not
depend on `npm run build` or bind a port (see `server/app.test.ts`).

`createApp()` also requires the torrent client. Tests pass a
`FakeWebTorrent` instead, so no test opens a peer port or touches the
network:

```ts
import type WebTorrent from 'webtorrent';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';

const client = new FakeWebTorrent();
const app = createApp({ staticDir, client: client as unknown as WebTorrent });
```

Streaming routes return byte ranges, so assert on the status (`206`/`416`),
`Content-Range` and the body, not just `200`. supertest only buffers text and
JSON, so give it a `.parse()` that collects the bytes (see `get()` in the
stream tests in `server/torrents-api.test.ts`). What happens when the browser
hangs up needs a real connection: those tests use `app.listen(0)`, `fetch`
and an `AbortController`, like the event stream test.

Server-sent events never end, so supertest can't read them. Test the pieces
instead: `EventStream` with a fake sink and `vi.useFakeTimers()`
(`server/event-stream.test.ts`), and the state rules as a pure function
(`server/torrent-state.test.ts`). The one end-to-end check starts the router
on an ephemeral port with `app.listen(0)`, reads events with `fetch` and a
stream reader, then aborts (see `GET /events` in
`server/torrents-api.test.ts`).

A restart is two routers on the same directory. `server/saved-torrents.test.ts`
and `server/torrents-restore.test.ts` give each test its own `DOWNLOAD_DIR`
from `mkdtempSync()`, build a router with a `SavedTorrents` on it, then build
a second one with a fresh `FakeWebTorrent` from what `saved.load()` returns,
as `server/start.ts` does at startup (Decision #13). Remove the directory in
`afterEach`.

The TV playlist's addresses depend on the request's `Host` header and the
machine's LAN addresses, so `server/tv-playlist.test.ts` sets `Host` with
supertest's `.set()` and passes `createApp()` its own `lanAddresses`
function rather than reading the real network interfaces.

Search can't reach Prowlarr or an indexer from the sandbox (Decision #49),
so `server/prowlarr.test.ts`, `server/search.test.ts` and
`server/search-api.test.ts` answer from Prowlarr responses recorded on the
owner's Mac in step 6.0, in `test/fixtures/prowlarr/` (its README says what
each file is). They hand `Prowlarr` a fake `fetch` that returns the recorded
search and, for its download links, the `301` to a magnet the trial saw.
Record new responses the same way, on a real Prowlarr, and replace its API
key with `REDACTED_KEY` before committing them.

The sandbox can't download Prowlarr either, so `server/prowlarr-runner.test.ts`
(step 6.2) runs a stand-in: a short Node program named `Prowlarr`, packed into
a `.tar.gz` the way Prowlarr packs its releases (`Prowlarr/Prowlarr`), and
served by a fake GitHub with its real sha256 as the digest. It answers
`/ping` and `/api/v1/search`, checks the API key, and writes each start's
arguments and `PROWLARR__` settings to `starts.jsonl` in its data folder. A
file `mode` there holding `crash` or `hang` makes it exit at start or never
answer `/ping`. The tests start real processes, so each picks a random port
away from `9696` and stops its runner in `afterEach`. What only the real
Prowlarr shows (its start on a Mac, macOS prompts, the release's folder
layout) is checked on the owner's Mac in step 6.6.

## Client tests

`client/src/main.tsx` is the entry point and runs as soon as it is imported,
so don't test it directly. Put logic in its own modules that take what they
need as arguments (a root element, an API helper) and keep `main.tsx`
to wiring them together. Then a test builds its own DOM:

```ts
import { afterEach, expect, it, vi } from 'vitest';
import { sampleSummary } from './sample-data.js';
import { torrentForm } from './torrent-form.js';

afterEach(() => {
  document.body.replaceChildren();
});

it('adds a magnet link', async () => {
  const api = {
    addMagnet: vi.fn().mockResolvedValue(sampleSummary()),
    addTorrentFile: vi.fn(),
  };
  const root = torrentForm({ api, onAdded: vi.fn() });
  document.body.append(root);
  // ...fill in the input, submit, assert on api and root
});
```

A component in `client/src/ui/` is tested by rendering it into a host
element with Preact's `render()`, then rendering it again with new props to
check what changes and what stays (see `client/src/ui/components.test.tsx`):

```tsx
const host = document.createElement('div');
render(<StatusBanner message={null} />, host);
const banner = host.firstElementChild as HTMLElement;
render(<StatusBanner message="Connection lost" />, host);
expect(banner.hidden).toBe(false);
```

Render `null` into the host in `afterEach`, so effects such as the Help
guide's `?` listener are removed. `client/src/test-setup.ts` makes Preact
render a hook's state change at once instead of on the next microtask, so a
test can check the page straight after a click. Effects from `useEffect` still
run after a paint; the Help guide test waits for its key listener.

The browser doesn't run WebTorrent (see [ARCHITECTURE.md](ARCHITECTURE.md)),
so client tests stub the server's API rather than mocking WebTorrent: pass
the module a fake `api` object (see `client/src/torrent-list.test.ts`), or
pass `createApi()` a fake `fetch` (see `client/src/api.test.ts`).
`client/src/sample-data.ts` builds torrents shaped like the server's answers;
its types come from `server/torrents-api.ts`, so they can't drift.

jsdom lacks three browser APIs the page uses:

- **`EventSource`.** `startLiveUpdates()` takes a `createEventSource`
  function, so `client/src/live-updates.test.ts` passes a fake that opens,
  sends events, drops (the browser retries by itself) or refuses (a `503`,
  after which the browser gives up), and switches `document.visibilityState`.
- **`<dialog>`'s `showModal()` and `close()`.** `client/src/ui/components.test.tsx`
  stands in for them on `HTMLDialogElement.prototype`.
- **Media playback.** jsdom's `<video>` never loads or plays, and `load()` and
  `pause()` only log "not implemented". `client/src/player.test.ts` stubs
  them (and `play()`) on `HTMLMediaElement.prototype`, dispatches `waiting`,
  `stalled`, `canplay`, `loadedmetadata`, `ended` and `error` itself, and defines
  `video.error` for the error code. jsdom's `videoWidth` is always 0, which
  looks like a picture the browser can't decode, so tests that need a picture
  define it. jsdom's `readyState` is 0 and `buffered` is empty, so the buffer
  health tests (step 3.5) define `readyState`, `duration`, `currentTime` and
  `buffered` on the element, and pass `createPlayer()` a `now` clock for the
  slow-download warning's delay. The arithmetic itself is pure
  (`client/src/buffer-health.ts`).
  The player controls (step 3.6) are tested in
  `client/src/ui/player-controls.test.tsx`, which gives the `<video>` its own
  `paused`, `currentTime`, `duration`, `play()` and `pause()`, and renders
  inside `act()` from `preact/test-utils` so the effects that wire the media
  events and the keyboard have run. jsdom has no `textTracks` or full-screen
  API, so the controls treat them as missing; the full-screen test stubs
  `document.fullscreenEnabled` and the target's `requestFullscreen()`.
  Real playback in Chromium is covered by the end-to-end test below, which
  presses the player's Play and Full screen buttons; seeking and subtitles
  are checked by hand in a browser.

The DLNA server's XML (`didl()`, `soapArgs()`, the SSDP messages) is pure
and tested on its own; its routes are driven with supertest and SOAP bodies
in `server/dlna.test.ts`. `SsdpServer` takes a `createSocket` function, so
`server/ssdp.test.ts` passes a fake UDP socket that records what is sent on
which interface, delivers searches from chosen addresses, or fails to bind,
with `vi.useFakeTimers()` for the reply delay and the 10-minute
announcements. No test opens port 1900.

Pure functions such as `isMagnetURI()` (`server/magnet.ts`),
`selectMedia()` (`server/media.ts`) and `filterSources()`
(`server/torrent-sources.ts`) need no DOM or fake client at all; prefer them
where you can.

What happens when a native module can't load is tested in a child process,
because module hooks and imports can't be undone inside the test run:
`server/peer-support.test.ts` runs `node --import tsx` with a resolve hook
that makes `node-datachannel` fail, and checks that `webtorrent` loads with
`disableWebRTC()` and fails without it.

## Mocking WebTorrent

Unit tests never join a real swarm: it would open ports, depend on the
network and be slow. Use the shared fake in `test/mocks/webtorrent.ts`. The
exception is `server/peer-handshake.test.ts`, which checks a fix inside
WebTorrent's own peer code: it runs a real client with DHT, trackers and LSD
off and dials it over loopback.
Prefer passing a `new FakeWebTorrent()` to the code under test (see
[Server tests](#server-tests)). Where code creates the client itself,
replace the module:

```ts
import { afterEach, vi } from 'vitest';
import { FakeWebTorrent } from '../../test/mocks/webtorrent.js';

vi.mock('webtorrent', () => import('../../test/mocks/webtorrent.js'));

afterEach(() => FakeWebTorrent.reset());
```

Code under test then gets a `FakeWebTorrent` from `new WebTorrent()`. Grab it
from `FakeWebTorrent.instances`, which is typed as the fake. A test that calls
`new WebTorrent()` itself gets the real module's types, so cast it with
`as unknown as FakeWebTorrent` (see `createClient()` in
`test/mocks/webtorrent.test.ts`). Then drive the swarm with the test-only helpers:

- `torrent.simulateMetadata({ name, files: [{ name, length, path }] })` sets
  `torrent.metadata`, emits `metadata` and then `ready`. Pass `ready: false`
  to stop after `metadata`, as the real client does while it verifies data
  on disk, then call `torrent.simulateReady()`. `metadata` sets the
  `.torrent` bytes it holds (empty by default)
- `torrent.simulateDownload(bytes, { downloadSpeed, numPeers })` emits `download`
- `torrent.simulateWire(address, type)` connects a peer: adds a `FakeWire`
  (default `127.0.0.1:688x`, `'tcpOutgoing'`) to `torrent.wires`, adds one to
  `numPeers` and emits `wire`. `wire.destroy()` takes it out again
- `torrent.pause()`, `torrent.resume()` and `torrent.paused` behave like the
  real ones: while paused `addPeer()` returns `false`. `torrent.urlList` holds
  web seeds and `torrent.addedWebSeeds` records `addWebSeed()` calls
- `torrent.simulateFileDownload(index, bytes)` adds bytes to one file
  (`file.downloaded`, `file.progress`) and the torrent; the file is `done`
  once all its bytes are in, and the torrent once every file is. Use it
  where progress or `seeding` over the selection matters (Decisions #18
  and #23)
- `torrent.simulatePieces([0, 2])` marks pieces verified in
  `torrent.bitfield`, which exists from `simulateMetadata()` on; pieces are
  `torrent.pieceLength` (16 KiB) long and each file's `offset` follows the
  files before it
- `torrent.simulateDone()` marks every file and the torrent done and emits `done`
- `torrent.simulateNoPeers(source)` emits `noPeers` with `'tracker'`, `'dht'`,
  `'lsd'` or `'ut_pex'`
- `torrent.simulateError(err)` fails the torrent as the real client does: it
  is destroyed (deleting its store with `destroyStoreOnDestroy`) and removed
  from `client.torrents`, then `error` is emitted on the torrent, or on the
  client if the torrent has no `error` listener, then `close`
- `client.simulateError(err)` emits `error` on the client
- `file.createReadStream({ start, end })` streams the range and records it in
  `file.readStreams` (`{ start, end, stream }`). Byte `i` of a fake file is
  `i % 256`; `fakeFileBytes(start, end)` builds the expected body. Like the
  real file, `end: 0` reads to the end of the file. A file made with
  `available: n` serves only its first `n` bytes and then waits, as the real
  stream waits for pieces, until it is destroyed. A file made with
  `content: bytes` serves those bytes instead, for tests that read real media
  headers; `test/mocks/media-bytes.ts` builds small MKV and MP4 headers
  (step 4.6)
- `file.type` is the MIME type from the extension (a few common ones), or
  the `type` option
- `file.streamTo(element)` records the element in `file.streamedTo`
- `client.simulateListening(port)` emits `listening` and makes `address()`
  return the port (it returns `null` before that and after `destroy()`).
  Like the real client, each torrent added before then leaves a one-off
  `listening` listener on the client, so a test that adds more than ten
  torrents should call `simulateListening()` first, or Node warns of a leak
- `FakeWebTorrent.UTP_SUPPORT` stands for whether `utp-native` loaded; set it
  to `false` to test the TCP-only path, and back to `true` afterwards

The fake also records what the server passes in: `client.opts` (ports,
`tracker.wrtc`), `torrent.path` from `add()`'s `path` option, and
`torrent.storeDestroyed`, which is `true` when removing or destroying the
torrent would have deleted its files (`destroyStore` or
`destroyStoreOnDestroy`), and `torrent.deselect`. A torrent added with
`deselect: true` starts with every `file.selected` false until `file.select()`;
`selected` is fake-only, as the real file doesn't expose it. Like the real client, `get()` and `remove()` are
async and `remove()` rejects for an unknown torrent, so `await` them.

`add()` takes the info hash from a parsed torrent (what the API passes) or a
hex magnet link, as the real client does. For anything else, such as a raw
`.torrent` buffer, it uses a fixed default or the `infoHash` option.

API tests that upload a `.torrent` file build one with `parse-torrent`'s
`toTorrentFile()` (see `torrentFile()` in `server/torrents-api.test.ts`), so
the real parser runs and no fixture file is needed.

If the app starts using more of the WebTorrent API, add it to the fake (and
to `test/mocks/webtorrent.test.ts`) rather than mocking ad hoc in each test.

The fake is plain TypeScript on `node:events` and `node:stream`, so it works
in both the `server` and `client` test projects.

## Component gallery and style checks

The component gallery (`client/gallery/`, see
[README](README.md#component-gallery)) is the visual check for UI changes:
open it with `npm run dev` at `/gallery/` and look at the states you touched,
in light and dark and at phone width. When you add a component or a state,
add an entry to `client/src/gallery/entries.tsx`.

Two tests keep it honest without screenshots:

- `client/src/gallery/gallery.test.ts` renders every entry in jsdom and fails
  if one throws or comes out empty, if a state badge tone has no entry, or if
  the theme switch stops setting `data-theme`.
- `client/src/styles/styles.test.ts` fails on a colour, length or opacity
  literal in `components.css` (use a token from `tokens.css`), on a `var()`
  no token defines, and if the forced dark theme drifts from the OS one.

## End-to-end test

`npm run test:e2e` (step 4.5) runs `e2e/playback.spec.ts` with
[Playwright](https://playwright.dev) in Chromium. `playwright.config.ts`
starts the built app with `npm start` on `127.0.0.1:1235` (`E2E_PORT`
changes it), with a fresh `DOWNLOAD_DIR` in the system temp directory that
global teardown removes, random peer ports, and DLNA and mDNS off. The test
seeds `e2e/fixtures/clip.webm` from a WebTorrent client in the test process
with the DHT, trackers and LSD off, adds it in the page with a magnet that
carries only `x.pe=127.0.0.1:<seeder port>`, presses Play and waits for the
`<video>` to pass one second with a picture and no error. Nothing leaves the
machine, so it also runs where the DHT and trackers can't be reached.

A second project, `phone`, runs `e2e/phone.spec.ts` as a 320 px wide touch
screen (Playwright's Galaxy S9+). It adds its own copy of the clip, checks
the list and the paused player don't scroll sideways, and fails if any of
the player's controls starts or ends outside the video. It guards the fix in
PR #48, where the custom controls ran off a phone screen. It is not a check
on a real phone, in Safari or with a screen reader; those stay in step 3.10.

Playwright's Chromium has no H.264, so the fixture is VP9 and Opus (6 s,
320x180, about 200 KB), made with `ffmpeg -f lavfi -i
testsrc2=size=320x180:rate=25 -f lavfi -i sine=frequency=440 -t 6 -c:v
libvpx-vp9 -b:v 200k -c:a libopus -b:a 48k clip.webm`.

Install the browser once with `npx playwright install chromium`. It is not
part of `npm test`, because it builds the app and needs that browser. Run it
before pushing changes to adding torrents, streaming, the player or the
page's layout. `npx playwright test --project phone` runs only the phone
check. On a
failure, `npx playwright test --trace on` records a trace to open with
`npx playwright show-trace`.

## Manual testing

Peer connectivity with outside swarms, other browsers, codecs and TVs can
only be checked with the real client and real devices. Check them by hand:

1. `npm start` (it builds first), then open `http://localhost:1234`. Use
   `npm run dev` for quick UI work, but check playback against the built
   app served by Express.
2. Test both kinds of swarm the server should reach:
   - an ordinary BitTorrent torrent (TCP/uTP peers, DHT), for example a
     Linux distribution ISO or an open-licensed film
   - a WebRTC-seeded torrent such as WebTorrent's demo, Sintel
     (`https://webtorrent.io/torrents/sintel.torrent`)
3. To test DHT alone, use a magnet link with no `tr=` trackers.
4. Open a LAN URL printed at startup on another device (a phone, a TV
   browser) and check it plays there too.
5. Watch the server log for errors, the browser console, and for M4 steps
   the `<video>` element's `waiting` and `stalled` events. Seek forward to
   check the range requests.
   For the player controls (step 3.6), check with the mouse, the keyboard
   alone (Tab to each control; Space, K, the arrows, J, L, M, F, C, Home,
   End, the number keys, > and <) and on a phone: subtitles turn on from
   the menu and stay on for the next episode, the speed menu works,
   picture-in-picture opens, media keys play and pause, the seek bar's
   light grey map grows as a slow download goes on (step 3.9), full screen keeps the countdown in view and the next episode, and
   "Use the browser's controls" brings back the native ones after a reload.
6. Restart the server with Ctrl+C and `npm start` while a torrent is part
   downloaded. It should come back with the same progress, selected files
   and paused state, and its files should still be in `DOWNLOAD_DIR`.
   To check the disk limit (Decision #36), set a limit on the Settings page a
   little above what the torrents use now, and play or add something. Once
   usage reaches it, the downloading torrents show "Paused: disk limit
   reached", the list shows the amber disk-limit banner, and adding another
   is refused; raising the limit, or unticking the checkbox (which greys
   out the number) and saving, resumes them.
   A restart keeps the limit. Put a folder of your own in `DOWNLOAD_DIR`
   and reload: it shows under Leftover files, and Delete removes it after
   the confirmation.

7. To see how playback copes when peers slow down (step 3.5), seed a file
   you made from a second WebTorrent client on the same machine with the
   DHT, trackers and LSD off, and add it with a magnet carrying
   `x.pe=127.0.0.1:<its port>`. Change the seeder's speed with
   `client.throttleUpload(bytesPerSecond)` during playback (`-1` removes the
   limit): above the video's bitrate the stats line's "buffered" figure
   stays up; below it the warning line appears before the video stops to
   buffer; at 0 the status turns to "Waiting for data from peers". An
   ffmpeg test clip works, for example `ffmpeg -f lavfi -i
   testsrc2=size=640x360:rate=25 -f lavfi -i sine -t 240 -c:v libvpx -b:v
   1200k -c:a libopus Clip.webm`.

8. For the TV playlist (step 3.11), open the `/tv.m3u` address shown under
   **Watch on TV** (Settings page) in VLC on the TV (Stream, or Network Stream). Each video
   should be listed by name, play, and seek; playing one of a paused torrent
   should resume it. Without a TV, `cvlc --play-and-exit -vv <address>`
   (VLC refuses to run as root) logs each entry's name and its `Range`
   requests.

9. For DLNA browsing (step 3.12), open VLC on the TV, then Browse, Local
   network: "stream on" and the computer's name should be listed, each
   torrent a folder of its videos, and a video with subtitles should offer
   them in VLC's subtitles menu. Check that only opening a video, not
   browsing a folder, selects it in the page. Without a TV, `cvlc -vv
   --services-discovery=upnp` logs `Adding server 'stream on ...'`, and
   `cvlc -vv --play-and-exit --run-time=3 --sub-track=0
   "upnp://http://<LAN address>:1234/dlna/control/ContentDirectory?ObjectID=0"`
   browses the folders, plays each video and loads its subtitles. Stopping the
   server, or turning the DLNA switch off under Settings, sends `ssdp:byebye`
   and turning it on sends `ssdp:alive` again; a script that joins `239.255.255.250:1900`
   shows the announcements.

10. For `stream.local` (step 5.2), open `http://stream.local:1234` on a
   phone and on another computer on the same network, and scan the startup
   QR code with a phone's camera. The terminal logs `mDNS: answering a lookup
   of stream.local from <address>` once per device. On the server's own Mac,
   `dns-sd -G v4 stream.local` shows the address. On Linux, `avahi-resolve -n
   stream.local` or a script that sends an `A` query to `224.0.0.251:5353`
   works too. Stopping the server sends the goodbye, after which the name
   stops resolving. A second copy of the server on the network takes
   `stream-2.local`.

11. For the Docker image (step 5.1), on Linux with Docker running:
    `docker compose up -d --build`, then `docker compose ps` should show `healthy`
    within about 30 seconds, and `docker compose logs` the box's LAN
    addresses and `peers over TCP, uTP, DHT, LSD, trackers, WebRTC` (a
    missing uTP or WebRTC means a native module didn't build). Add the
    seeder from item 7 (`x.pe=127.0.0.1:<port>` works, as the container
    shares the host's network), play it and check `/tv.m3u`, DLNA and `stream.local` as in
    items 8 to 10. `docker compose restart` should restore the torrent and
    the settings, and `docker compose down` should log
    `SIGTERM received, shutting down` and stop in about a second. Repeat
    with `compose.bridge.yaml`: healthy, the page and the playlist work on
    the host's LAN address. On a Raspberry Pi, the same build should
    produce an arm64 image with uTP and WebRTC loaded.

12. For search (milestone M7, step 6.6), on the computer that runs the
    server: under Settings, turn on **Search torrent sites**. It should show
    the download, then "Prowlarr is running" within about a minute, with no
    macOS prompt, and the terminal `Prowlarr <version> running for search
    on http://127.0.0.1:<port>`. Press **Choose sites** and tick two or
    three sites: each should say it answered, or why not, and after
    **Done** Settings lists just those. On a phone, Choose sites should
    fill the screen, and the list should scroll under **Done**. Then, from
    a phone, search for an
    open-licensed film on the Search page, check the tiles at that width,
    add one, and play it in the page and in VLC on the TV. Search for a
    film on the Internet Archive (for example *Night of the Living Dead*),
    add it and check it downloads from the web seeds at a usable speed.
    Stop the server with Ctrl+C: Prowlarr should stop with it (`ps` shows
    no `Prowlarr`). Start it again: search comes back on by itself. Remove
    Prowlarr should delete `DOWNLOAD_DIR/.prowlarr`.

13. For search posters (step 6.9a), on the computer that runs the server:
    under Settings, Posters, paste the TMDB API Read Access Token from
    themoviedb.org/settings/api and save it: it should say the key is
    saved, and the box should not show it again. On the Search page in
    Chrome or Firefox and on the phone, search for a film (for example
    *Night of the Living Dead*) and a show with a season: each should be
    one group with the right poster and title, its versions underneath.
    A name that is no film or show stays a tile of its own. Turn **Show
    posters in search results** off: groups stay, with no picture boxes,
    and the server log shows no lookups. `DOWNLOAD_DIR/.posters` should
    hold `tmdb-key`, `lookups.json` and the images.

Real peer tests use your network and upload to the swarm (see
[ARCHITECTURE.md](ARCHITECTURE.md#seeding)). Remove test torrents afterwards
and clear the download directory.

Only use content you have the right to share: open-licensed films such as
Sintel or Big Buck Bunny, or files you made yourself.

Record what you checked by hand in the pull request description.
