import { join } from 'node:path';
import express, {
  type ErrorRequestHandler,
  type Request,
  type Response,
  Router,
} from 'express';
import parseTorrent, {
  type Instance as ParsedTorrent,
  toMagnetURI,
} from 'parse-torrent';
import type WebTorrent from 'webtorrent';
import type { Torrent } from 'webtorrent';
import { type CodecProbe, rokuIssues } from './codec-probe.js';
import type { DiskLimit } from './disk-limit.js';
import { EpisodePrefetch } from './episode-prefetch.js';
import { EventStream, SSE_HEADERS } from './event-stream.js';
import { filePieces } from './file-pieces.js';
import { streamFile } from './file-stream.js';
import { type FileWarning, fileWarnings } from './file-warnings.js';
import { removeEmptyFolders } from './leftovers.js';
import { isMagnetURI } from './magnet.js';
import {
  type FileMedia,
  type MediaFileInput,
  type MediaSelection,
  matchSubtitles,
  mediaKind,
  nextEpisode,
  type SubtitleMatch,
  selectMedia,
} from './media.js';
import type { SavedTorrent, SavedTorrents } from './saved-torrents.js';
import { serveSubtitle } from './subtitles.js';
import {
  addTorrent,
  allowListeningWaiters,
  pauseTorrent,
  removeTorrent,
  resumeTorrent,
} from './torrent-client.js';
import type { Inspector, VideoFacts } from './torrent-inspect.js';
import {
  isVideoFile,
  mediaInputs,
  selectionProgress,
  TorrentSelection,
} from './torrent-selection.js';
import { filterSources } from './torrent-sources.js';
import {
  type TorrentState,
  TorrentWatch,
  torrentState,
} from './torrent-state.js';

// A .torrent file holds 20 bytes per piece, so even a 100 GB torrent with
// 256 KiB pieces needs about 8 MB. Most are well under 1 MB.
export const MAX_TORRENT_FILE_BYTES = 10 * 1024 * 1024;

// Decision #21: each open event stream holds a socket and costs a JSON
// serialisation per second, so the server limits them. One per visible tab is
// far below this on a home LAN.
export const MAX_EVENT_STREAMS = 32;

// How long a refused event stream client should wait before trying again.
const EVENT_STREAM_RETRY_SECONDS = 10;

const INFO_HASH = /^[0-9a-f]{40}$/i;
const FILE_INDEX = /^(0|[1-9][0-9]{0,8})$/;

export interface TorrentsRouterOptions {
  client: WebTorrent;
  downloadDir: string;
  // Open event streams allowed at once; tests lower it.
  maxEventStreams?: number;
  // Decision #13: where torrents are saved so they survive a restart, and the
  // ones saved last time, to add again now. Without it nothing is saved.
  saved?: SavedTorrents;
  restore?: readonly SavedTorrent[];
  // Decision #36: pauses downloads and refuses new torrents at the disk
  // limit. Without it there is no limit.
  disk?: DiskLimit;
  // Step 4.2c: reads complete videos' codecs for the Roku marks. Without it
  // the marks come from file names.
  probe?: CodecProbe;
  // Step 4.6: reads the main video's header as soon as the file list is
  // known. Without it the summary carries only the file-list warnings.
  inspector?: Inspector;
}

// Answered when adding or resuming a torrent at the disk limit.
export const DISK_LIMIT_MESSAGE =
  'The downloads have reached the disk limit. Remove a torrent or raise the limit in Settings.';

// What the list and the event stream show per torrent.
export interface TorrentSummary {
  infoHash: string;
  name: string | null;
  magnetURI: string;
  // False while a magnet link's metadata is still being fetched from peers.
  hasMetadata: boolean;
  // True once WebTorrent has also checked any data already on disk, so the
  // files can be streamed. Can lag hasMetadata for a large existing download.
  ready: boolean;
  // Total size in bytes; null until the metadata arrives.
  length: number | null;
  // Bytes in the files being downloaded (Decision #18): the main video and
  // its subtitles, plus any other video played. Null until the metadata
  // arrives.
  selectedLength: number | null;
  // Share of the selected bytes on disk, 0 to 1 (Decision #23).
  progress: number;
  // Index of the file to play by default; null until the metadata arrives,
  // and for a torrent with no video.
  mainFile: number | null;
  numPeers: number;
  downloadSpeed: number;
  uploadSpeed: number;
  // See torrentState(). An `error` torrent is no longer in the client; it is
  // listed until it is deleted or added again.
  state: TorrentState;
  // Why it failed; null unless state is `error`.
  errorMessage: string | null;
  // Step 4.6: what is in it; null until the metadata arrives.
  inspection: TorrentInspection | null;
}

// Step 4.6: what a torrent holds, shown as soon as it is added.
export interface TorrentInspection {
  // From the file list (file-warnings.ts), so known before any download.
  warnings: FileWarning[];
  // Main-sized videos, such as the episodes of a season, so the page can say
  // the facts are about the first.
  mainVideos: number;
  // The main video's header (torrent-inspect.ts); null for a torrent with no
  // video, or when the server reads no headers.
  video: VideoFacts | null;
}

// media and sample come from selectMedia() (server/media.ts).
export interface TorrentFileInfo extends FileMedia {
  // Position in the torrent; stable, so later steps can address files by it.
  index: number;
  name: string;
  // Relative to DOWNLOAD_DIR, e.g. "Sintel/Sintel.mp4" for a multi-file torrent.
  path: string;
  length: number;
  // Downloading in the background, rather than only fetched while played.
  selected: boolean;
  // For a video, the subtitle files that go with it (Decision #20); empty
  // for anything else.
  subtitles: SubtitleMatch[];
  // Step 4.2c: for a video, why a Roku probably can't play it, such as
  // "HEVC video"; empty when it should play there, and for anything else.
  roku: string[];
  // Step 3.15: for a video, the index of the episode the player offers when
  // it ends (nextEpisode(), the one step 3.13 downloads ahead); otherwise null.
  next: number | null;
}

// One torrent with its files. files and videos are null while the metadata
// is pending.
export interface TorrentDetail extends TorrentSummary {
  files: TorrentFileInfo[] | null;
  // Indexes of every video file, in the order to list them.
  videos: number[] | null;
}

// `metadata` is set as soon as the info dictionary arrives. `ready` comes
// later, after WebTorrent verifies existing data, so it would hide the files
// of a large torrent for no reason.
function hasMetadata(torrent: Torrent): boolean {
  return torrent.metadata != null;
}

// Right after add() the real client hasn't parsed the torrent yet, so the
// caller passes the parsed torrent it already has.
// What the router remembers about its torrents beyond WebTorrent's fields.
interface Tracking {
  watch: TorrentWatch;
  selection: TorrentSelection;
  disk?: DiskLimit;
  probe?: CodecProbe;
  inspector?: Inspector;
  // fileWarnings() per torrent, for the same reason as `media`.
  warnings: WeakMap<Torrent, FileWarning[]>;
  // selectMedia() per torrent: the file list never changes once known, and
  // the list is summarised every second.
  media: WeakMap<Torrent, MediaSelection<MediaFileInput>>;
}

function mediaOf(
  torrent: Torrent,
  media: Tracking['media'],
): MediaSelection<MediaFileInput> {
  let result = media.get(torrent);
  if (!result) {
    result = selectMedia(mediaInputs(torrent));
    media.set(torrent, result);
  }
  return result;
}

function inspect(torrent: Torrent, tracking: Tracking): TorrentInspection {
  let warnings = tracking.warnings.get(torrent);
  if (!warnings) {
    warnings = fileWarnings(torrent.files);
    tracking.warnings.set(torrent, warnings);
  }
  const selection = mediaOf(torrent, tracking.media);
  const { mainFile } = selection;
  return {
    warnings,
    mainVideos: selection.mainVideos,
    video:
      mainFile !== null && tracking.inspector
        ? tracking.inspector.facts(torrent, mainFile)
        : null,
  };
}

function summarize(
  torrent: Torrent,
  tracking: Tracking,
  parsed?: ParsedTorrent,
): TorrentSummary {
  const { watch, selection, media, disk } = tracking;
  const selected = hasMetadata(torrent) ? selection.get(torrent) : undefined;
  const progress = selected
    ? selectionProgress(torrent.files, selected)
    : undefined;
  return {
    infoHash: torrent.infoHash || (parsed?.infoHash ?? ''),
    name: torrent.name || parsed?.name || null,
    magnetURI: torrent.magnetURI || (parsed ? toMagnetURI(parsed) : ''),
    hasMetadata: hasMetadata(torrent),
    ready: torrent.ready,
    length: hasMetadata(torrent) ? torrent.length : null,
    selectedLength: progress?.selectedLength ?? null,
    progress: progress?.progress ?? torrent.progress,
    mainFile: hasMetadata(torrent) ? mediaOf(torrent, media).mainFile : null,
    numPeers: torrent.numPeers,
    // WebTorrent's speeds are moving averages that take seconds to fall to 0
    // after a pause, though nothing is transferring.
    downloadSpeed: torrent.paused ? 0 : torrent.downloadSpeed,
    uploadSpeed: torrent.paused ? 0 : torrent.uploadSpeed,
    state: torrentState({
      failed: false,
      paused: torrent.paused,
      diskFull: disk?.pausedByLimit(torrent),
      done: progress?.done ?? torrent.done,
      hasMetadata: hasMetadata(torrent),
      numPeers: torrent.numPeers,
      noPeersReported: watch.noPeersReported(torrent),
    }),
    errorMessage: null,
    inspection: hasMetadata(torrent) ? inspect(torrent, tracking) : null,
  };
}

function describe(torrent: Torrent, tracking: Tracking): TorrentDetail {
  if (!hasMetadata(torrent)) {
    return {
      ...summarize(torrent, tracking),
      files: null,
      videos: null,
    };
  }
  const selected = tracking.selection.get(torrent);
  const { files, videos } = mediaOf(torrent, tracking.media);
  return {
    ...summarize(torrent, tracking),
    files: files.map((file) => ({
      ...file,
      selected: selected?.has(file.index) ?? false,
      subtitles: isVideoFile(file.name)
        ? matchSubtitles(files, file.index)
        : [],
      roku: isVideoFile(file.name)
        ? rokuIssues(torrent, file.index, tracking.probe)
        : [],
      next: videos.includes(file.index) ? nextEpisode(files, file.index) : null,
    })),
    videos,
  };
}

function sendError(
  res: Response,
  status: number,
  error: string,
  extra: object = {},
): void {
  res.status(status).json({ error, ...extra });
}

// What adding a torrent gives: its summary, or the error to answer with.
export type AddOutcome =
  | { torrent: TorrentSummary }
  | { status: number; error: string; extra?: object };

// The router, and the add path for other routers to use (step 6.1).
export type TorrentsRouter = Router & {
  add: (torrentId: string | Uint8Array) => Promise<AddOutcome>;
  // The info hashes of every torrent in the list, to mark search results
  // that are already added.
  has: (infoHash: string) => boolean;
};

export function torrentsRouter({
  client,
  downloadDir,
  maxEventStreams = MAX_EVENT_STREAMS,
  saved,
  restore = [],
  disk,
  probe,
  inspector,
}: TorrentsRouterOptions): TorrentsRouter {
  const router = Router();
  const watch = new TorrentWatch(client);
  // For saving: when each torrent was added and its filtered magnet link. The
  // real torrent's infoHash is only set once WebTorrent has parsed it, a tick
  // after add(), so it is kept here too.
  const origins = new WeakMap<
    Torrent,
    { infoHash: string; addedAt: number; magnetURI: string }
  >();

  // Saves what a restart needs to add the torrent again as the user left it.
  const save = (torrent: Torrent): void => {
    const origin = origins.get(torrent);
    if (!saved || !origin || !client.torrents.includes(torrent)) return;
    const { infoHash, ...choices } = origin;
    const selected = selection.get(torrent);
    void saved.save(infoHash, {
      ...choices,
      // A pause by the disk limit isn't saved: the limit pauses it again
      // after a restart if it is still reached.
      paused: torrent.paused && !disk?.pausedByLimit(torrent),
      selected: selected ? [...selected].sort((a, b) => a - b) : null,
    });
  };

  const selection = new TorrentSelection(save);
  const prefetch = new EpisodePrefetch(selection, (bytes) => {
    const usage = disk?.usage();
    return !usage || usage.limit === null || usage.used + bytes <= usage.limit;
  });
  const tracking: Tracking = {
    watch,
    selection,
    media: new WeakMap(),
    warnings: new WeakMap(),
    disk,
    probe,
    inspector,
  };
  if (disk) {
    disk.downloading = (torrent) => {
      const selected = hasMetadata(torrent) && selection.get(torrent);
      return selected
        ? !selectionProgress(torrent.files, selected).done
        : false;
    };
  }

  // At the disk limit only torrents that would download nothing may run.
  const blockedByDisk = (torrent: Torrent): boolean =>
    disk ? disk.reached() && disk.downloading(torrent) : false;

  const findTorrent = (infoHash: string): Torrent | undefined =>
    client.torrents.find((torrent) => torrent.infoHash === infoHash);

  // Resolves :infoHash to a running torrent or a failed one, or sends the
  // 400/404 and returns undefined.
  const torrentFromParams = (
    req: Request,
    res: Response,
  ): { torrent?: Torrent; failed?: TorrentSummary } | undefined => {
    const infoHash = String(req.params.infoHash);
    if (!INFO_HASH.test(infoHash)) {
      sendError(res, 400, 'infoHash must be 40 hex characters');
      return undefined;
    }
    const torrent = findTorrent(infoHash.toLowerCase());
    if (torrent) return { torrent };
    const failed = watch.getFailed(infoHash.toLowerCase());
    if (failed) return { failed };
    sendError(res, 404, 'No torrent with that info hash');
    return undefined;
  };

  // Adds a torrent that passed the checks in POST /, or one saved before the
  // last restart with what the user had chosen for it.
  const start = (parsed: ParsedTorrent, restored?: SavedTorrent): Torrent => {
    // Hand over the parsed torrent so WebTorrent never re-reads the input.
    const torrent = addTorrent(client, parsed, downloadDir);
    const { infoHash } = parsed;
    origins.set(torrent, {
      infoHash,
      addedAt: restored?.addedAt ?? Date.now(),
      magnetURI: toMagnetURI(parsed),
    });
    selection.watch(torrent, restored?.selected);
    watch.watch(torrent, infoHash, () => summarize(torrent, tracking, parsed));
    if (restored?.paused) pauseTorrent(torrent);
    if (!saved) return torrent;

    save(torrent);
    // The .torrent, so a magnet link needn't fetch its metadata again.
    const saveMetadata = () => {
      if (torrent.metadata && client.torrents.includes(torrent)) {
        void saved.saveTorrentFile(infoHash, torrent.metadata);
      }
    };
    if (torrent.metadata) saveMetadata();
    else torrent.once('metadata', saveMetadata);
    // A failed torrent's files are gone (Decision #22), so it isn't restored.
    // TorrentWatch listened first, so the failure is already recorded; it
    // isn't when WebTorrent only dropped a duplicate of a running torrent.
    torrent.once('error', () => {
      if (watch.getFailed(infoHash)) void saved.delete(infoHash);
    });
    return torrent;
  };

  allowListeningWaiters(client, restore.length);
  for (const entry of restore) {
    // Checked again in case the saved sources predate a change to the filter.
    const filtered = filterSources(entry.parsed);
    if (findTorrent(entry.infoHash)) continue;
    start(filtered.torrent, entry);
  }

  // The checks and the add itself, shared by POST / and by the search API's
  // add (step 6.1), so a torrent from a search result is treated exactly like
  // one pasted or uploaded.
  const add = async (torrentId: string | Uint8Array): Promise<AddOutcome> => {
    let parsed: ParsedTorrent;
    try {
      parsed = await parseTorrent(torrentId);
    } catch {
      return { status: 400, error: 'Not a valid .torrent file' };
    }
    // Decision #11: drop xs= and trackers or web seeds on local addresses.
    const filtered = filterSources(parsed);
    parsed = filtered.torrent;
    if (filtered.dropped.length > 0) {
      console.warn(
        `torrent ${parsed.infoHash}: ignoring sources the server must not contact:`,
        filtered.dropped.join(', '),
      );
    }

    const existing = findTorrent(parsed.infoHash);
    if (existing) {
      return {
        status: 409,
        error: 'This torrent has already been added',
        extra: { torrent: summarize(existing, tracking) },
      };
    }

    if (disk?.reached()) return { status: 507, error: DISK_LIMIT_MESSAGE };

    const torrent = start(parsed);
    return { torrent: summarize(torrent, tracking, parsed) };
  };

  const list = (): TorrentSummary[] => [
    ...client.torrents.map((torrent) => summarize(torrent, tracking)),
    ...watch.failed(),
  ];

  const events = new EventStream('torrents', list);

  router.get('/', (_req, res) => {
    res.json(list());
  });

  // Server-sent events: the same list as GET /, sent at once and then
  // whenever it changes, checked once a second. Registered before /:infoHash,
  // which would answer 400 for "events". Above the cap it answers 503, which
  // EventSource treats as final, so the page retries on its own timer.
  router.get('/events', (_req, res) => {
    if (events.size >= maxEventStreams) {
      res.set('Retry-After', String(EVENT_STREAM_RETRY_SECONDS));
      return sendError(res, 503, 'Too many open event streams');
    }
    res.writeHead(200, SSE_HEADERS);
    res.flushHeaders();
    events.subscribe(res);
  });

  // Takes JSON { "magnet": "magnet:?..." } or a .torrent file sent as the raw
  // body with Content-Type application/x-bittorrent.
  router.post(
    '/',
    express.json(),
    express.raw({
      type: 'application/x-bittorrent',
      limit: MAX_TORRENT_FILE_BYTES,
    }),
    async (req, res) => {
      let torrentId: string | Uint8Array;
      if (req.is('application/x-bittorrent')) {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return sendError(res, 400, 'The .torrent file is empty');
        }
        torrentId = req.body;
      } else if (req.is('application/json')) {
        const magnet: unknown = req.body?.magnet;
        if (!isMagnetURI(magnet)) {
          return sendError(
            res,
            400,
            'magnet must be a magnet: link with a BitTorrent info hash',
          );
        }
        torrentId = magnet;
      } else {
        return sendError(
          res,
          415,
          'Send JSON {"magnet": "..."} or a .torrent file as application/x-bittorrent',
        );
      }

      const added = await add(torrentId);
      if ('error' in added) {
        return sendError(res, added.status, added.error, added.extra);
      }
      res
        .status(201)
        .location(`${req.baseUrl}/${added.torrent.infoHash}`)
        .json(added.torrent);
    },
  );

  // 200 either way: a torrent still fetching its metadata is a normal state,
  // reported as hasMetadata: false with files and length null. A failed
  // torrent has no files any more, so they are null too.
  router.get('/:infoHash', (req, res) => {
    const found = torrentFromParams(req, res);
    if (found?.torrent) res.json(describe(found.torrent, tracking));
    else if (found?.failed) {
      res.json({
        ...found.failed,
        files: null,
        mainFile: null,
        videos: null,
      } satisfies TorrentDetail);
    }
  });

  // Resolves :infoHash and :index to a file of a running torrent whose file
  // list is known, or sends the error and returns undefined.
  const fileFromParams = (
    req: Request,
    res: Response,
  ): { torrent: Torrent; index: number } | undefined => {
    const found = torrentFromParams(req, res);
    if (!found) return undefined;
    if (found.failed) {
      sendError(res, 409, 'This torrent failed; add it again to retry');
      return undefined;
    }
    const torrent = found.torrent as Torrent;
    if (!hasMetadata(torrent)) {
      sendError(res, 409, 'The file list is still being fetched from peers');
      return undefined;
    }
    const index = String(req.params.index);
    if (!FILE_INDEX.test(index)) {
      sendError(res, 400, 'index must be a whole number');
      return undefined;
    }
    if (!torrent.files[Number(index)]) {
      sendError(res, 404, 'No file with that index');
      return undefined;
    }
    return { torrent, index: Number(index) };
  };

  // The file's bytes, for a <video src>. Answers Range requests with 206, so
  // the browser can start and seek before the download is done. Express also
  // routes HEAD here.
  //
  // With ?play, as in the TV playlist (Decision #32), it also does what the
  // page's Play does for a video: selects it so the rest downloads in the
  // background (Decision #18) and resumes a paused torrent. Both are
  // idempotent, so every Range request of a seek can repeat them.
  router.get('/:infoHash/files/:index/stream', (req, res) => {
    const found = fileFromParams(req, res);
    if (!found) return;
    const { torrent, index } = found;
    const playing =
      req.method === 'GET' && isVideoFile(torrent.files[index].name);
    // Step 3.13: whoever streams it (the page, the playlist, DLNA), the next
    // episode downloads once this one is on disk.
    if (playing) prefetch.playing(torrent, index);
    if (playing && req.query.play !== undefined) {
      selection.selectVideo(torrent, index);
      // At the disk limit it stays paused; what is on disk still plays.
      if (torrent.paused && !blockedByDisk(torrent)) {
        disk?.release(torrent);
        resumeTorrent(torrent);
        save(torrent);
      }
    }
    streamFile(req, res, torrent.files[index]);
  });

  // Step 3.8: which parts of the file are on disk, as up to 200 segments
  // (FilePieces), for the seek bar's pieces map. Polled by the player rather
  // than sent on the event stream, since only an open player needs it.
  // Reading it selects nothing.
  router.get('/:infoHash/files/:index/pieces', (req, res) => {
    const found = fileFromParams(req, res);
    if (!found) return;
    const { torrent, index } = found;
    res.set('Cache-Control', 'no-store');
    res.json(filePieces(torrent, torrent.files[index]));
  });

  // Starts downloading another video and its subtitles in the background
  // (Decision #18), e.g. the next episode once the player opens it. What was
  // selected before stays selected.
  router.post('/:infoHash/files/:index/select', (req, res) => {
    const found = fileFromParams(req, res);
    if (!found) return;
    const { torrent, index } = found;
    if (!isVideoFile(torrent.files[index].name)) {
      return sendError(res, 400, 'Only a video can be selected');
    }
    selection.selectVideo(torrent, index);
    res.status(204).end();
  });

  // A subtitle file as WebVTT for a <track> (Decision #20): .vtt as is,
  // .srt converted.
  router.get('/:infoHash/files/:index/subtitles.vtt', (req, res) => {
    const found = fileFromParams(req, res);
    if (!found) return;
    const file = found.torrent.files[found.index];
    if (mediaKind(file.name) !== 'subtitle') {
      return sendError(res, 400, 'Only a .srt or .vtt file has subtitles');
    }
    serveSubtitle(res, file);
  });

  // Pause stops all transfer for the torrent; resume picks it up again.
  // Both are idempotent. Either one takes a torrent the disk limit paused
  // back into the user's hands, but resume is refused while the limit is
  // reached.
  for (const [action, apply] of [
    ['pause', pauseTorrent],
    ['resume', resumeTorrent],
  ] as const) {
    router.post(`/:infoHash/${action}`, (req, res) => {
      const found = torrentFromParams(req, res);
      if (!found) return;
      if (found.failed) {
        return sendError(
          res,
          409,
          'This torrent failed; add it again to retry',
        );
      }
      if (action === 'resume' && blockedByDisk(found.torrent as Torrent)) {
        return sendError(res, 507, DISK_LIMIT_MESSAGE);
      }
      disk?.release(found.torrent as Torrent);
      apply(found.torrent as Torrent);
      save(found.torrent as Torrent);
      res.status(204).end();
    });
  }

  router.delete('/:infoHash', async (req, res) => {
    const found = torrentFromParams(req, res);
    if (!found) return;
    if (found.torrent) {
      // A multi-file torrent's folder, which its store leaves behind empty.
      const folder = hasMetadata(found.torrent)
        ? found.torrent.files[0]?.path.split(/[/\\]/)[0]
        : undefined;
      await removeTorrent(client, found.torrent.infoHash);
      inspector?.forget(found.torrent.infoHash);
      if (folder && found.torrent.files.length > 1) {
        await removeEmptyFolders(join(downloadDir, folder));
      }
      await saved?.delete(found.torrent.infoHash);
      // Resume what the limit paused, if this freed enough.
      disk?.check();
    } else if (found.failed) watch.forget(found.failed.infoHash);
    res.status(204).end();
  });

  // Body parser errors carry a status: 413 for an oversized .torrent file,
  // 400 for malformed JSON. Anything else is ours.
  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.too.large') {
      return sendError(
        res,
        413,
        `The .torrent file is larger than ${MAX_TORRENT_FILE_BYTES} bytes`,
      );
    }
    if (err?.type === 'entity.parse.failed') {
      return sendError(res, 400, 'The request body is not valid JSON');
    }
    console.error('torrent API error:', err);
    sendError(res, 500, 'Internal error');
  };
  router.use(onError);

  return Object.assign(router, {
    add,
    has: (infoHash: string) =>
      findTorrent(infoHash.toLowerCase()) !== undefined ||
      watch.getFailed(infoHash.toLowerCase()) !== undefined,
  });
}
