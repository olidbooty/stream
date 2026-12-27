import type { RefObject } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  type ControlsActions,
  type ControlsState,
  RATES,
  SEEK_PAGE,
  SEEK_STEP,
  VOLUME_STEP,
} from './player-controls.js';

// How long the controls stay up after the pointer last moved, while the
// video plays.
export const IDLE_MS = 3000;

// Safari before 16.4 and iPhone: the prefixed APIs.
interface WebkitDocument {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void;
}
interface WebkitElement {
  webkitRequestFullscreen?: () => void;
}
interface WebkitVideo {
  // iPhone only goes full screen with its own player, which keeps subtitles.
  webkitEnterFullscreen?: () => void;
}

// Step 3.7: the subtitles last picked, by label, so the next video (the
// next episode, say) shows the same language. For this page only.
let chosenTrack: string | null = null;

// Picture-in-picture, where the browser has it and allows it here.
function pipVideo(): Element | null {
  return document.pictureInPictureElement ?? null;
}

function canPip(video: HTMLVideoElement | null): boolean {
  return Boolean(
    document.pictureInPictureEnabled &&
      video &&
      typeof video.requestPictureInPicture === 'function' &&
      !video.disablePictureInPicture,
  );
}

// Subtitles sit this many lines up from the bottom while the controls show,
// so the bar doesn't cover them, as the native controls do.
const CUE_LINE_RAISED = -5;

function placeCues(video: HTMLVideoElement, raised: boolean): void {
  for (const track of textTracks(video)) {
    if (track.mode !== 'showing') continue;
    for (const cue of Array.from(track.cues ?? [])) {
      if ('line' in cue) {
        (cue as VTTCue).line = raised ? CUE_LINE_RAISED : 'auto';
      }
    }
  }
}

function fullscreenElement(): Element | null {
  return (
    document.fullscreenElement ??
    (document as WebkitDocument).webkitFullscreenElement ??
    null
  );
}

function pageCanFullscreen(): boolean {
  return Boolean(
    document.fullscreenEnabled ??
      (document as WebkitDocument).webkitFullscreenEnabled,
  );
}

// jsdom has no textTracks.
function textTracks(video: HTMLVideoElement | null): TextTrack[] {
  return video?.textTracks ? Array.from(video.textTracks) : [];
}

function bufferedRanges(video: HTMLVideoElement | null): [number, number][] {
  const ranges = video?.buffered;
  if (!ranges) return [];
  return Array.from({ length: ranges.length }, (_, i) => [
    ranges.start(i),
    ranges.end(i),
  ]);
}

function read(
  video: HTMLVideoElement | null,
  target: HTMLElement | null,
): ControlsState {
  const tracks = textTracks(video);
  return {
    playing: video ? !video.paused && !video.ended : false,
    currentTime: video?.currentTime ?? 0,
    duration: video?.duration ?? Number.NaN,
    volume: video?.volume ?? 1,
    muted: video?.muted ?? false,
    fullscreen: target !== null && fullscreenElement() === target,
    canFullscreen:
      pageCanFullscreen() ||
      typeof (video as WebkitVideo | null)?.webkitEnterFullscreen ===
        'function',
    tracks: tracks.map((track) => track.label),
    track: tracks.findIndex((track) => track.mode === 'showing'),
    rate: video?.playbackRate ?? 1,
    pip: video !== null && pipVideo() === video,
    canPip: canPip(video),
    buffered: bufferedRanges(video),
  };
}

function same(a: ControlsState, b: ControlsState): boolean {
  return (Object.keys(a) as (keyof ControlsState)[]).every((key) =>
    key === 'tracks' || key === 'buffered'
      ? JSON.stringify(a[key]) === JSON.stringify(b[key])
      : Object.is(a[key], b[key]),
  );
}

// Keys the page leaves alone: typing, a dialog (the Help guide), and
// Space or Enter on a button or link, which press it.
function ignored(event: KeyboardEvent, ownRange: boolean): boolean {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey)
    return true;
  const target = event.target as HTMLElement | null;
  if (!target?.closest) return false;
  if (target.closest('dialog, [role="menu"], [contenteditable="true"]'))
    return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT' && !ownRange) return true;
  if (
    (event.key === ' ' || event.key === 'Enter') &&
    target.closest('a, button')
  )
    return true;
  return false;
}

const MEDIA_EVENTS = [
  'play',
  'pause',
  'ended',
  'timeupdate',
  'durationchange',
  'loadedmetadata',
  'seeking',
  'volumechange',
  'emptied',
  'ratechange',
  'progress',
  'enterpictureinpicture',
  'leavepictureinpicture',
];

// Ties the controls to a <video> (step 3.6): its state, what the buttons do,
// the keyboard shortcuts, and hiding the controls while it plays.
// `fullscreenTarget` is what goes full screen: the whole player, so the
// countdown and the status line stay in view.
export function useVideoControls(
  videoRef: RefObject<HTMLVideoElement | null>,
  fullscreenTarget: () => HTMLElement | null,
  enabled: boolean,
  // For the Media Session: what the system's media controls show.
  title = '',
): {
  state: ControlsState;
  actions: ControlsActions;
  idle: boolean;
  wake(): void;
} {
  const [state, setState] = useState<ControlsState>(() => read(null, null));
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetRef = useRef(fullscreenTarget);
  targetRef.current = fullscreenTarget;

  // Only a real change renders: timeupdate fires four times a second.
  const sync = useCallback(() => {
    const next = read(videoRef.current, targetRef.current());
    setState((last) => (same(last, next) ? last : next));
  }, [videoRef]);

  // Shows the controls again and hides them after IDLE_MS of playing.
  const wake = useCallback(() => {
    setIdle(false);
    if (idleTimer.current !== null) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      idleTimer.current = null;
      const video = videoRef.current;
      if (video && !video.paused) setIdle(true);
    }, IDLE_MS);
  }, [videoRef]);

  const actions: ControlsActions = {
    onPlayPause() {
      const video = videoRef.current;
      if (!video) return;
      if (video.paused || video.ended) video.play()?.catch(() => {});
      else video.pause();
    },
    onSeek(seconds) {
      const video = videoRef.current;
      if (!video || !Number.isFinite(video.duration)) return;
      video.currentTime = Math.min(Math.max(seconds, 0), video.duration);
      sync();
    },
    onVolume(volume) {
      const video = videoRef.current;
      if (!video) return;
      video.volume = Math.min(Math.max(volume, 0), 1);
      video.muted = video.volume === 0;
    },
    onMute() {
      const video = videoRef.current;
      if (!video) return;
      if (video.muted || video.volume === 0) {
        video.muted = false;
        if (video.volume === 0) video.volume = 1;
      } else {
        video.muted = true;
      }
    },
    onFullscreen() {
      const video = videoRef.current;
      const target = targetRef.current();
      if (fullscreenElement()) {
        if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
        else (document as WebkitDocument).webkitExitFullscreen?.();
        return;
      }
      if (target && pageCanFullscreen()) {
        if (target.requestFullscreen)
          target.requestFullscreen().catch(() => {});
        else (target as WebkitElement).webkitRequestFullscreen?.();
      } else {
        (video as WebkitVideo | null)?.webkitEnterFullscreen?.();
      }
    },
    onTrack(index) {
      const video = videoRef.current;
      if (!video) return;
      const all = textTracks(video);
      all.forEach((track, each) => {
        track.mode = each === index ? 'showing' : 'disabled';
      });
      chosenTrack = all[index]?.label ?? null;
      sync();
    },
    onRate(rate) {
      const video = videoRef.current;
      if (video) video.playbackRate = rate;
    },
    onPip() {
      const video = videoRef.current;
      if (!video) return;
      if (pipVideo() === video) document.exitPictureInPicture().catch(() => {});
      else video.requestPictureInPicture?.().catch(() => {});
    },
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    sync();
    for (const type of MEDIA_EVENTS) video.addEventListener(type, sync);
    // Subtitle tracks arrive with the <track> elements and change mode.
    const tracks = video.textTracks;
    // A new video shows the subtitles last picked, if it has them.
    const restore = () => {
      const all = textTracks(video);
      if (chosenTrack === null || all.some((t) => t.mode === 'showing')) {
        sync();
        return;
      }
      const match = all.findIndex((t) => t.label === chosenTrack);
      if (match >= 0) actionsRef.current.onTrack(match);
      else sync();
    };
    restore();
    tracks?.addEventListener?.('addtrack', restore);
    tracks?.addEventListener?.('change', sync);
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    const wakeOnPause = () => setIdle(false);
    video.addEventListener('pause', wakeOnPause);
    video.addEventListener('play', wake);
    return () => {
      for (const type of MEDIA_EVENTS) video.removeEventListener(type, sync);
      tracks?.removeEventListener?.('addtrack', restore);
      tracks?.removeEventListener?.('change', sync);
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
      video.removeEventListener('pause', wakeOnPause);
      video.removeEventListener('play', wake);
      if (idleTimer.current !== null) clearTimeout(idleTimer.current);
    };
  }, [videoRef, sync, wake]);

  // The keyboard shortcuts, page-wide while the player shows: the same
  // keys as the big video sites, and as the native controls where they
  // have one.
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const video = videoRef.current;
      if (!video) return;
      const target = event.target as HTMLElement | null;
      const onSeekBar = target?.classList?.contains('player-controls__seek');
      const onVolume = target?.classList?.contains('player-controls__volume');
      if (ignored(event, Boolean(onSeekBar || onVolume))) return;
      const act = actionsRef.current;
      const seekBy = (seconds: number) =>
        act.onSeek(video.currentTime + seconds);
      const volumeBy = (step: number) =>
        act.onVolume((video.muted ? 0 : video.volume) + step);
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      // The volume bar keeps its own arrow keys.
      if (onVolume && key.startsWith('Arrow')) return;
      switch (key) {
        case ' ':
        case 'k':
          act.onPlayPause();
          break;
        case 'ArrowLeft':
          seekBy(-SEEK_STEP);
          break;
        case 'ArrowRight':
          seekBy(SEEK_STEP);
          break;
        case 'j':
          seekBy(-SEEK_PAGE);
          break;
        case 'l':
          seekBy(SEEK_PAGE);
          break;
        case 'PageDown':
          if (!onSeekBar) return;
          seekBy(-SEEK_PAGE);
          break;
        case 'PageUp':
          if (!onSeekBar) return;
          seekBy(SEEK_PAGE);
          break;
        case 'ArrowUp':
          if (onSeekBar) seekBy(SEEK_STEP);
          else volumeBy(VOLUME_STEP);
          break;
        case 'ArrowDown':
          if (onSeekBar) seekBy(-SEEK_STEP);
          else volumeBy(-VOLUME_STEP);
          break;
        case 'Home':
          act.onSeek(0);
          break;
        case 'End':
          act.onSeek(video.duration);
          break;
        case 'm':
          act.onMute();
          break;
        case 'f':
          act.onFullscreen();
          break;
        case '>':
        case '<': {
          const at = RATES.indexOf(video.playbackRate);
          const from = at === -1 ? RATES.indexOf(1) : at;
          const to = from + (key === '>' ? 1 : -1);
          if (to < 0 || to >= RATES.length) break;
          act.onRate(RATES[to]);
          break;
        }
        case 'c': {
          // Cycles off, then each track.
          const all = textTracks(video);
          const count = all.length;
          if (count === 0) return;
          const showing = all.findIndex((track) => track.mode === 'showing');
          act.onTrack(showing + 1 >= count ? -1 : showing + 1);
          break;
        }
        default:
          if (/^[0-9]$/.test(key) && Number.isFinite(video.duration)) {
            act.onSeek((video.duration * Number(key)) / 10);
            break;
          }
          return;
      }
      event.preventDefault();
      wake();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled, videoRef, wake]);

  // Step 3.7: the Media Session, so media keys, headsets and a phone's lock
  // screen show the title and play, pause and seek this video.
  useEffect(() => {
    const video = videoRef.current;
    const session = globalThis.navigator?.mediaSession;
    if (!video || !session) return;
    if (typeof MediaMetadata === 'function') {
      session.metadata = new MediaMetadata({ title });
    }
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => video.play()?.catch(() => {})],
      ['pause', () => video.pause()],
      [
        'seekbackward',
        (details) =>
          actionsRef.current.onSeek(
            video.currentTime - (details.seekOffset ?? SEEK_PAGE),
          ),
      ],
      [
        'seekforward',
        (details) =>
          actionsRef.current.onSeek(
            video.currentTime + (details.seekOffset ?? SEEK_PAGE),
          ),
      ],
      [
        'seekto',
        (details) => {
          if (details.seekTime !== undefined)
            actionsRef.current.onSeek(details.seekTime);
        },
      ],
    ];
    const set = (handler: (pair: (typeof handlers)[number]) => void) => {
      for (const pair of handlers) {
        // A browser throws for an action it doesn't know.
        try {
          handler(pair);
        } catch {}
      }
    };
    set(([action, handler]) => session.setActionHandler(action, handler));
    const position = () => {
      if (!Number.isFinite(video.duration)) return;
      try {
        session.setPositionState?.({
          duration: video.duration,
          playbackRate: video.playbackRate,
          position: Math.min(video.currentTime, video.duration),
        });
      } catch {}
    };
    for (const type of ['durationchange', 'ratechange', 'seeked', 'play']) {
      video.addEventListener(type, position);
    }
    return () => {
      for (const type of ['durationchange', 'ratechange', 'seeked', 'play']) {
        video.removeEventListener(type, position);
      }
      set(([action]) => session.setActionHandler(action, null));
      session.metadata = null;
    };
  }, [videoRef, title]);

  // Step 3.7: subtitles move up out of the controls' way while they show.
  const shown = enabled && !(idle && state.playing);
  const raised = useRef(shown);
  raised.current = shown;
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    placeCues(video, shown);
    // Cues load after the track, and a new one may become active.
    const place = () => placeCues(video, raised.current);
    const tracks = textTracks(video);
    for (const track of tracks) track.addEventListener?.('cuechange', place);
    return () => {
      for (const track of tracks) {
        track.removeEventListener?.('cuechange', place);
      }
    };
  }, [videoRef, shown, state.track]);

  return { state, actions, idle: idle && state.playing, wake };
}
