# Prowlarr responses recorded in step 6.0

Recorded on 28 Dec 26 on the owner's Intel Mac (macOS 15.7.9) from Prowlarr
3.2.1.5871, the `osx-core-x64.tar.gz` build from Prowlarr's GitHub releases
(sha256 matched the release's digest). Prowlarr ran headless on 127.0.0.1:9696
with its own data folder. The API key is replaced by `REDACTED_KEY` wherever
Prowlarr echoed it back.

| File | What it is |
| --- | --- |
| `search-linux.json` | Real `GET /api/v1/search?query=…&type=search` rows from LinuxTracker, TorrentsCSV and Knaben, cut down to Linux images. TorrentsCSV rows have no `magnetUrl`; the magnet is in `guid` |
| `search-no-results.json` | A search with no matches: `200` and `[]` |
| `indexer-add-internet-archive-timeout.json` | The `400` body of `POST /api/v1/indexer` when Prowlarr's own test of the Internet Archive timed out after 100 s |
| `public-indexer-tests.json` | `POST /api/v1/indexer/test` for each of the 85 public definitions: 48 passed |

These copies were carried over from the Mac in step 6.1, where the recording
was committed on a local branch only. Every value is as recorded, except in
`search-linux.json`: each `link=` value in a `magnetUrl` is Prowlarr's
opaque, encrypted base64 blob of 1,878 to 2,107 characters, shortened here to
`SHORTENED-<length>-CHARS-OF-PROWLARR-BASE64`, and the three later
LinuxTracker `guid` magnets are given the first one's 20 trackers.
Nothing in stream reads either.

## What the spike found

- **Start.** `Prowlarr -nobrowser -data=<dir>` with `PROWLARR__AUTH__APIKEY`,
  `PROWLARR__SERVER__PORT` and `PROWLARR__SERVER__BINDADDRESS=127.0.0.1`
  answers `/ping` within 2 s, also on first run and after a `kill -9`.
  SIGTERM stops it in 0.2 s. It leaves `prowlarr.pid` in the data folder
  even on a clean stop, and starts fine with a stale one. About 220 MB of
  memory, 232 MB unpacked, 6 MB of data. No macOS prompt appeared: the
  build is ad hoc signed and a download made by curl carries no quarantine
  flag, so nothing went through Gatekeeper.
- **Lock it down.** With `PROWLARR__AUTH__METHOD=External` the page
  `/initialize.json` hands the API key to anything that asks, without a
  login. With `PROWLARR__AUTH__METHOD=Basic` and
  `PROWLARR__AUTH__REQUIRED=Enabled` and no user, the UI and
  `/initialize.json` redirect to a login nobody can pass, and the API still
  takes the key. Allowed Hosts is unset, so a request with any `Host`
  header is served.
- **Updates.** The built-in updater (tested from 3.1.0 to 3.2.1 under a
  Node parent standing in for stream) kills every process named Prowlarr
  on the machine, then starts the new version detached (parent PID 1),
  with the old environment. `PROWLARR__UPDATE__MECHANISM=External` and
  `PROWLARR__UPDATE__AUTOMATICALLY=False` turn it off.
- **Internet Archive.** Prowlarr's Internet Archive indexer times out.
  archive.org answers the same query in under 2 s with a browser user
  agent, and returns 429 or stalls when the user agent starts with
  `Prowlarr/`. Its definition also hard-codes 1 seeder and 1 leecher.
- **Search.** One search across four indexers takes 1 to 2.5 s. Every row
  had `infoHash`, `seeders`, `leechers`, `size`, `publishDate` and
  `indexer`. `magnetUrl` and `downloadUrl` are Prowlarr links of the form
  `http://127.0.0.1:9696/<id>/download?apikey=…&link=…`, which answer 301
  to a `magnet:` link.
- **Public indexers.** Of 85, 48 passed Prowlarr's test, 21 were blocked by
  Cloudflare, 11 could not connect, 2 were refused (403), 2 timed out (the
  Internet Archive and MagnetDownload) and 1 generic RSS entry needs an
  address. "Passed" means the site answered; NZBIndex, which passed, is
  Usenet, not torrents.
