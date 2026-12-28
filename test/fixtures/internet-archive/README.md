# Internet Archive responses recorded in step 6.1a

Recorded on 28 Dec 26 from the cloud sandbox, with stream's own user agent
(`stream/0.1 (self-hosted torrent streamer)`). archive.org answered every
request at once (about 0.6 s), with no 429.

| File | What it is |
| --- | --- |
| `search-night-of-the-living-dead.json` | The real `advancedsearch.php` answer to the query `InternetArchive.searchUrl()` builds for "night of the living dead", film, at `rows=5` instead of 50 |
| `item-files.json` | `GET https://archive.org/metadata/<id>/files` for two items from that search, cut down to name, source, format and size, without the `.thumbs/` images |

Also seen, not recorded:

- `https://archive.org/download/<id>/<id>_archive.torrent` answers `302`
  to a data node such as `dn710704.ca.archive.org`, which
  `isArchiveUrl()` accepts. The sandbox couldn't reach the data nodes, so
  the `.torrent` itself was not fetched here; 6.6 does that on the Mac.
- A query of only Lucene syntax, such as `title:(x) OR "night`, becomes
  `title:(title AND x AND or AND night)` and answers 200 with no results.
- Every row had `btih`. `item_size` counts every file of the item, derived
  copies included: one 1080p item was 62 GB.
