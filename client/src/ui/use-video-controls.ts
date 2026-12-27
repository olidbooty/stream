import type { RefObject } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import {
  type ControlsActions,
  type ControlsState,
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
  };
}

function same(a: ControlsState, b: ControlsState): boolean {
  return (Object.keys(a) as (keyof ControlsState)[]).every((key) =>
    key === 'tracks'
      ? a.tracks.join('\n') === b.tracks.join('\n')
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
  if (target.closest('dialog, [contenteditable="true"]')) return true;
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
];

// Ties the controls to a <video> (step 3.6): its state, what the buttons do,
// the keyboard shortcuts, and hiding the controls while it plays.
// `fullscreenTarget` is what goes full screen: the whole player, so the
// countdown and the status line stay in view.
export function useVideoControls(
  videoRef: RefObject<HTMLVideoElement | null>,
  fullscreenTarget: () => HTMLElement | null,
  enabled: boolean,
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
      textTracks(video).forEach((track, each) => {
        track.mode = each === index ? 'showing' : 'disabled';
      });
      sync();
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
    tracks?.addEventListener?.('addtrack', sync);
    tracks?.addEventListener?.('change', sync);
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    const wakeOnPause = () => setIdle(false);
    video.addEventListener('pause', wakeOnPause);
    video.addEventListener('play', wake);
    return () => {
      for (const type of MEDIA_EVENTS) video.removeEventListener(type, sync);
      tracks?.removeEventListener?.('addtrack', sync);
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

  return { state, actions, idle: idle && state.playing, wake };
}
