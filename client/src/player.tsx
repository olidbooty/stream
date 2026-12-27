import { createRef, render } from 'preact';
import type { MediaVideo } from '../../server/media-folder.js';
import type {
  TorrentDetail,
  TorrentSummary,
} from '../../server/torrents-api.js';
import {
  type Api,
  mediaStreamUrl,
  mediaSubtitlesUrl,
  streamUrl,
  subtitlesUrl,
} from './api.js';
import {
  bufferedAhead,
  isDownloadSlow,
  slowDownloadMessage,
} from './buffer-health.js';
import { mediaPlayerStats, playerStats, trackLabel } from './format.js';
import {
  mediaErrorProblem,
  type PlaybackProblem,
  pictureMissingProblem,
} from './media-error.js';
import { mediaPlayHref, type PlayRoute, playHref } from './player-route.js';
import { LinkButton } from './ui/button.js';
import { el } from './ui/dom.js';
import {
  type PlayerStatusAction,
  type PlayerStatusTone,
  type UpNext,
  VideoPlayer,
  type VideoPlayerProps,
} from './ui/video-player.js';

// How long a <video> can sit in `waiting` before the status blames the swarm
// rather than ordinary buffering.
export const PEER_WAIT_MS = 5000;
// How long the download has to stay too slow before the player warns, so a
// download still ramping up when playback starts doesn't flash a warning.
export const SLOW_WARN_MS = 3000;
// Step 3.15: how long the "Next: ..." countdown runs once a video ends.
export const UP_NEXT_SECONDS = 10;
// Step 3.6: set to '1' when the browser's own controls were chosen over
// ours. Kept until the parity check of step 3.10 passes.
export const NATIVE_CONTROLS_KEY = 'stream.nativeControls';
// Step 3.9: how often the seek bar's map asks which parts are on disk.
export const PIECES_POLL_MS = 2000;

// The episode to offer when a video ends.
interface NextVideo {
  title: string;
  href: string;
}

// What wire() changes on the video player the page shows.
interface Screen {
  video: HTMLVideoElement;
  setStatus(
    message: string | null,
    tone?: PlayerStatusTone,
    action?: PlayerStatusAction,
  ): void;
  setStats(text: string): void;
  setHealth(message: string | null): void;
  setUpNext(next: UpNext | null): void;
  setPieces(pieces: number[]): void;
}

type VideoView = Omit<
  VideoPlayerProps,
  | 'videoRef'
  | 'backHref'
  | 'nativeControls'
  | 'onNativeControlsChange'
  | 'fullscreenTarget'
>;

export interface PlayerOptions {
  api: Pick<
    Api,
    | 'getTorrent'
    | 'selectFile'
    | 'resumeTorrent'
    | 'getMediaFolder'
    | 'getPieces'
  >;
  // Where "Back to torrents" goes: the list's address.
  backHref?: string;
  // Injected so tests can drive the timer.
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  // Milliseconds, for SLOW_WARN_MS; injected so tests can drive it.
  now?: () => number;
  // Goes to a player address when the countdown ends; injected for tests.
  navigate?: (href: string) => void;
  // Remembers the choice of controls; none keeps it for this page only.
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface Player {
  element: HTMLElement;
  // Shows the video a route names. Resolves once it is on the page (or a
  // note saying why it can't be).
  open(route: PlayRoute): Promise<void>;
  // Stops playback and releases the stream.
  close(): void;
  // The live torrent list, for the stats line.
  update(torrents: TorrentSummary[]): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}

const isVideo = (media: string) =>
  media === 'video' || media === 'video-may-not-play';

// What the health checks read for a video of the media folder (step 5.3):
// all of it is on disk, so the download is never judged slow.
const ON_DISK: TorrentSummary = {
  infoHash: '',
  name: null,
  magnetURI: '',
  hasMetadata: true,
  ready: true,
  length: null,
  selectedLength: null,
  progress: 1,
  mainFile: null,
  numPeers: 0,
  downloadSpeed: 0,
  uploadSpeed: 0,
  state: 'seeding',
  errorMessage: null,
  inspection: null,
};

export function createPlayer({
  api,
  backHref = '#',
  setTimeout: startTimer = (callback, ms) =>
    globalThis.setTimeout(callback, ms),
  clearTimeout: stopTimer = (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now = () => Date.now(),
  navigate = (href) => {
    globalThis.location.hash = href;
  },
  storage = null,
}: PlayerOptions): Player {
  const element = el('div', { className: 'player' });
  let nativeControls = false;
  try {
    nativeControls = storage?.getItem(NATIVE_CONTROLS_KEY) === '1';
  } catch {}
  const chooseControls = (native: boolean) => {
    nativeControls = native;
    try {
      storage?.setItem(NATIVE_CONTROLS_KEY, native ? '1' : '0');
    } catch {}
    draw();
  };
  // Full screen is the whole player element, which stays on the page from
  // one episode to the next, so play-next keeps it (step 3.15).
  const fullscreenTarget = () => element;
  // What the player shows: nothing, a note, or a video. Each video gets its
  // own key, so a new one never reuses the last one's <video>.
  let view:
    | { kind: 'none' }
    | { kind: 'note'; text: string }
    | { kind: 'video'; key: number; props: VideoView } = { kind: 'none' };
  let mounted = 0;
  const videoRef = createRef<HTMLVideoElement>();

  function draw(): void {
    render(
      view.kind === 'note' ? (
        <div class="player__note">
          <p>{view.text}</p>
          <LinkButton href={backHref}>Back to torrents</LinkButton>
        </div>
      ) : view.kind === 'video' ? (
        <VideoPlayer
          key={view.key}
          {...view.props}
          backHref={backHref}
          videoRef={videoRef}
          nativeControls={nativeControls}
          onNativeControlsChange={chooseControls}
          fullscreenTarget={fullscreenTarget}
        />
      ) : null,
      element,
    );
  }

  let current: {
    infoHash: string;
    // Takes the latest from the event stream.
    refresh(torrent: TorrentSummary): void;
    cleanup(): void;
  } | null = null;
  // Bumped on every open and close, so a slow fetch for a route the user has
  // already left doesn't show up afterwards.
  let generation = 0;
  // The address the countdown (or its Play now) went to, so the video that
  // opens there starts by itself: the page has been clicked, so the browser
  // allows it.
  let autoplayHref: string | null = null;

  function note(text: string): void {
    view = { kind: 'note', text };
    draw();
  }

  // Shows a new video player and returns what wire() drives it with.
  function mount(props: VideoView): Screen {
    mounted += 1;
    const shown = { kind: 'video' as const, key: mounted, props };
    view = shown;
    draw();
    const video = videoRef.current;
    if (!video) throw new Error('the video player has no <video>');
    const change = (changes: Partial<VideoView>) => {
      shown.props = { ...shown.props, ...changes };
      // Only while it is still the one on the page.
      if (view === shown) draw();
    };
    return {
      video,
      setStatus: (message, tone, action) =>
        change({ status: message === null ? null : { message, tone, action } }),
      setStats: (stats) => change({ stats }),
      setHealth: (health) => change({ health }),
      setUpNext: (upNext) => change({ upNext }),
      setPieces: (pieces) => change({ pieces }),
    };
  }

  function release(): void {
    current?.cleanup();
    current = null;
  }

  // Maps the media events to the status line. `waiting` is ordinary
  // buffering at first; still waiting after PEER_WAIT_MS, or `stalled` while
  // waiting, means data isn't arriving from peers. A video that plays only
  // its sound keeps a warning up once buffering is over; an error replaces
  // everything (step 4.2a). Step 3.5 adds the seconds buffered ahead to the
  // stats line and warns while the download is slower than the video.
  function wire(
    player: Screen,
    file: { name: string; length: number },
    initial: TorrentSummary,
    stats: (
      torrent: TorrentSummary,
      ahead: number | null,
    ) => string = playerStats,
    next: NextVideo | null = null,
  ): { refresh(torrent: TorrentSummary): void; cleanup(): void } {
    const { video } = player;
    const fileName = file.name;
    let torrent = initial;
    // The download's speed is judged only once the video has played, and not
    // while an error is up.
    let judging = false;
    // When the download last turned too slow, and whether the warning is up.
    let slowSince: number | null = null;
    let warned = false;
    let waiting = false;
    let timer: unknown = null;
    // What the status line goes back to once nothing is loading: an error,
    // or the sound-only warning.
    let notice: PlaybackProblem | null = null;
    // Where a retry picks up again, once the reloaded stream has metadata.
    let resumeAt: number | null = null;
    // Reloading keeps the same src: the server answers a fresh range request.
    const retry = () => {
      resumeAt = video.currentTime;
      video.load();
    };
    const settle = () => {
      if (!notice) {
        player.setStatus(null);
        return;
      }
      const action = notice.retry
        ? { label: 'Retry', onClick: retry }
        : undefined;
      player.setStatus(notice.message, notice.tone, action);
    };
    const clearTimer = () => {
      if (timer !== null) stopTimer(timer);
      timer = null;
    };
    // Step 3.15: once the video ends, the next episode starts after a
    // countdown, unless it is cancelled or the video is played again.
    let countdown: unknown = null;
    const stopCountdown = () => {
      if (countdown !== null) stopTimer(countdown);
      countdown = null;
      player.setUpNext(null);
    };
    const playNext = (target: NextVideo) => {
      autoplayHref = target.href;
    };
    const tick = (target: NextVideo, seconds: number) => {
      if (seconds <= 0) {
        countdown = null;
        playNext(target);
        navigate(target.href);
        return;
      }
      player.setUpNext({
        ...target,
        seconds,
        onPlay: () => {
          if (countdown !== null) stopTimer(countdown);
          countdown = null;
          playNext(target);
        },
        onCancel: stopCountdown,
      });
      countdown = startTimer(() => tick(target, seconds - 1), 1000);
    };
    const peersSlow = () => player.setStatus('Waiting for data from peers…');
    const refreshHealth = () => {
      const loaded = video.readyState >= HTMLMediaElement.HAVE_METADATA;
      const ahead = loaded
        ? bufferedAhead(video.buffered, video.currentTime)
        : null;
      player.setStats(stats(torrent, ahead));
      const state = {
        ahead: ahead ?? 0,
        currentTime: video.currentTime,
        duration: video.duration,
        fileLength: file.length,
        downloadSpeed: torrent.downloadSpeed,
        downloaded: torrent.state === 'seeding',
      };
      const slow =
        judging &&
        ahead !== null &&
        isDownloadSlow(state, warned || slowSince !== null);
      if (!slow) {
        slowSince = null;
        warned = false;
      } else {
        slowSince ??= now();
        warned = now() - slowSince >= SLOW_WARN_MS;
      }
      player.setHealth(warned ? slowDownloadMessage(state) : null);
    };
    const handlers: Record<string, () => void> = {
      loadstart: () => {
        notice = null;
        judging = false;
        player.setStatus('Loading…');
        refreshHealth();
      },
      loadedmetadata: () => {
        if (video.videoWidth === 0) {
          notice = pictureMissingProblem(fileName);
          settle();
        }
        if (resumeAt !== null) {
          if (resumeAt > 0) video.currentTime = resumeAt;
          resumeAt = null;
          // Retry was a click, so the browser lets it play on.
          video.play()?.catch(() => {});
        }
      },
      waiting: () => {
        waiting = true;
        player.setStatus('Buffering…');
        clearTimer();
        timer = startTimer(() => {
          timer = null;
          if (waiting) peersSlow();
        }, PEER_WAIT_MS);
      },
      stalled: () => {
        if (waiting) peersSlow();
      },
      canplay: () => {
        waiting = false;
        clearTimer();
        settle();
      },
      playing: () => {
        waiting = false;
        clearTimer();
        settle();
        if (notice?.tone === 'error') return;
        judging = true;
        refreshHealth();
      },
      ended: () => {
        if (next && countdown === null) tick(next, UP_NEXT_SECONDS);
      },
      // Seeking back or pressing Play again means staying on this video.
      play: stopCountdown,
      seeking: () => {
        if (!video.ended) stopCountdown();
      },
      // The buffer grows (progress) and drains (timeupdate) between the
      // event stream's once-a-second updates.
      progress: refreshHealth,
      timeupdate: refreshHealth,
      error: () => {
        waiting = false;
        clearTimer();
        const problem = mediaErrorProblem(video.error?.code, fileName);
        if (!problem) return;
        // Kept until the next load: Chrome still fires `playing` when Play
        // is pressed on a failed stream.
        notice = problem;
        settle();
        judging = false;
        refreshHealth();
      },
    };
    for (const [type, handler] of Object.entries(handlers)) {
      video.addEventListener(type, handler);
    }
    refreshHealth();
    const cleanup = () => {
      clearTimer();
      if (countdown !== null) stopTimer(countdown);
      countdown = null;
      for (const [type, handler] of Object.entries(handlers)) {
        video.removeEventListener(type, handler);
      }
      // Dropping the source aborts the range request, so the server destroys
      // its read stream and stops prioritising those pieces.
      video.pause();
      for (const track of video.querySelectorAll('track')) track.remove();
      video.removeAttribute('src');
      video.load();
    };
    return {
      refresh(latest) {
        torrent = latest;
        refreshHealth();
      },
      cleanup,
    };
  }

  // Step 3.9: asks every PIECES_POLL_MS which parts of the file are on disk,
  // while the page is visible, until all of it is. Returns the stop.
  function pollPieces(
    player: Screen,
    infoHash: string,
    index: number,
  ): () => void {
    let stopped = false;
    let timer: unknown = null;
    const next = () => {
      if (!stopped) timer = startTimer(ask, PIECES_POLL_MS);
    };
    const ask = () => {
      timer = null;
      if (stopped) return;
      if (globalThis.document?.visibilityState === 'hidden') {
        next();
        return;
      }
      api.getPieces(infoHash, index).then(
        (answer) => {
          if (stopped) return;
          player.setPieces(answer.segments.length ? answer.segments : [1]);
          if (!answer.done) next();
        },
        // Tried again next time; the map just stays as it was.
        next,
      );
    };
    ask();
    return () => {
      stopped = true;
      if (timer !== null) stopTimer(timer);
    };
  }

  function show(detail: TorrentDetail, index: number): Screen | null {
    const file = detail.files?.find((each) => each.index === index);
    if (!file || !isVideo(file.media)) {
      note('That file is not a video in this torrent.');
      return null;
    }
    const player = mount({
      title: file.episode?.title ?? file.name,
      src: streamUrl(detail.infoHash, index),
      tracks: file.subtitles.map((subtitle) => ({
        src: subtitlesUrl(detail.infoHash, subtitle.index),
        language: subtitle.language,
        label: trackLabel(subtitle.language),
      })),
    });
    const after = detail.files?.find((each) => each.index === file.next);
    const next = after
      ? {
          title: after.episode?.title ?? after.name,
          href: playHref(detail.infoHash, after.index),
        }
      : null;
    const wired = wire(player, file, detail, playerStats, next);
    const stopPieces = pollPieces(player, detail.infoHash, index);
    current = {
      infoHash: detail.infoHash,
      refresh: wired.refresh,
      cleanup: () => {
        stopPieces();
        wired.cleanup();
      },
    };
    return player;
  }

  function showMedia(video: MediaVideo, folder: MediaVideo[]): Screen {
    const player = mount({
      title: video.title,
      src: mediaStreamUrl(video.id),
      // On the server's disk, all of it (step 5.3).
      pieces: [1],
      tracks: video.subtitles.map((subtitle) => ({
        src: mediaSubtitlesUrl(subtitle.id),
        language: subtitle.language,
        label: trackLabel(subtitle.language),
      })),
    });
    const after = folder.find((each) => each.id === video.next);
    // No info hash, so the torrent list never updates it.
    current = {
      infoHash: '',
      ...wire(
        player,
        video,
        ON_DISK,
        (_torrent, ahead) => mediaPlayerStats(ahead),
        after ? { title: after.title, href: mediaPlayHref(after.id) } : null,
      ),
    };
    return player;
  }

  // Starts a video the countdown went to.
  function autoplay(player: Screen | null, autoplaying: boolean): void {
    if (player && autoplaying) player.video.play()?.catch(() => {});
  }

  async function openMedia(
    mediaId: string,
    mine: number,
    autoplaying: boolean,
  ): Promise<void> {
    let video: MediaVideo | undefined;
    let videos: MediaVideo[] = [];
    try {
      ({ videos } = await api.getMediaFolder());
      video = videos.find((each) => each.id === mediaId);
    } catch (err) {
      if (mine === generation) note(`Couldn't open it: ${errorMessage(err)}`);
      return;
    }
    if (mine !== generation) return;
    if (!video) note('That video is no longer in your media folder.');
    else autoplay(showMedia(video, videos), autoplaying);
  }

  return {
    element,
    async open(route) {
      release();
      const mine = ++generation;
      const href =
        'mediaId' in route
          ? mediaPlayHref(route.mediaId)
          : playHref(route.infoHash, route.index);
      const autoplaying = autoplayHref === href;
      autoplayHref = null;
      note('Loading…');
      if ('mediaId' in route) {
        return openMedia(route.mediaId, mine, autoplaying);
      }
      let detail: TorrentDetail;
      try {
        detail = await api.getTorrent(route.infoHash);
      } catch (err) {
        if (mine === generation) note(`Couldn't open it: ${errorMessage(err)}`);
        return;
      }
      if (mine !== generation) return;
      if (detail.state === 'error') {
        note('This torrent failed, so it has nothing to play.');
        return;
      }
      if (!detail.files) {
        note('The file list is still coming from peers. Try again shortly.');
        return;
      }
      const file = detail.files.find((each) => each.index === route.index);
      // Decision #18: playing a video starts its background download, so the
      // rest of it is there when playback catches up. Playback doesn't wait
      // for this, and a failure only means slower buffering.
      if (file && isVideo(file.media) && !file.selected) {
        api.selectFile(detail.infoHash, file.index).catch(() => {});
      }
      // Pressing Play means the user wants the data, so a paused torrent
      // resumes; otherwise the video would buffer forever.
      if (file && isVideo(file.media) && detail.state === 'paused') {
        api.resumeTorrent(detail.infoHash).catch(() => {});
      }
      autoplay(show(detail, route.index), autoplaying);
    },
    close() {
      generation += 1;
      release();
      view = { kind: 'none' };
      draw();
    },
    update(torrents) {
      if (!current) return;
      const { infoHash, refresh } = current;
      const torrent = torrents.find((each) => each.infoHash === infoHash);
      if (torrent) refresh(torrent);
    },
  };
}
