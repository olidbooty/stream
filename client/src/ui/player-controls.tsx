import type { ComponentChildren } from 'preact';
import { formatClock } from '../format.js';
import {
  bufferedSpans,
  downloadedSpans,
  downloadedText,
  spansGradient,
} from '../pieces-map.js';
import { useUniqueId } from './dom.js';
import { PlayerMenu } from './player-menu.js';

// Where the video is, as the controls show it (step 3.6). Plain data, so
// the gallery can show any state without a video playing.
export interface ControlsState {
  playing: boolean;
  // Seconds. duration is NaN until the metadata is in, Infinity for a live
  // stream; either way the seek bar is off.
  currentTime: number;
  duration: number;
  // 0 to 1.
  volume: number;
  muted: boolean;
  fullscreen: boolean;
  // False where neither the page nor the video can go full screen.
  canFullscreen: boolean;
  // The subtitle tracks' labels, in order, and the one showing (-1: off).
  tracks: string[];
  track: number;
  // Step 3.7: playback speed, and picture-in-picture where the browser has
  // it.
  rate: number;
  pip: boolean;
  canPip: boolean;
  // Step 3.9: what the browser has buffered, [start, end] in seconds.
  buffered: [number, number][];
}

export interface ControlsActions {
  onPlayPause(): void;
  onSeek(seconds: number): void;
  onVolume(volume: number): void;
  onMute(): void;
  onFullscreen(): void;
  onTrack(index: number): void;
  onRate(rate: number): void;
  onPip(): void;
}

export type PlayerControlsProps = ControlsState &
  ControlsActions & {
    // Step 3.9: the share of each part of the file on disk (step 3.8's
    // segments), or null before the first answer. The seek bar maps it.
    pieces?: number[] | null;
  };

// The seek bar's own keys, as data for the keyboard handler: arrows move
// 5 s, Page Up and Down 10 s (step 3.6).
export const SEEK_STEP = 5;
export const SEEK_PAGE = 10;
export const VOLUME_STEP = 0.05;
// The speed menu, as the native controls offer it.
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function rateLabel(rate: number): string {
  return rate === 1 ? 'Normal' : `${rate}×`;
}

// 24 px line icons; the button's aria-label is its name.
function Icon({ children }: { children: ComponentChildren }) {
  return (
    <svg
      class="player-controls__icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const PLAY = <path class="player-controls__fill" d="M8 5v14l11-7z" />;
const PAUSE = (
  <path class="player-controls__fill" d="M6 5h4v14H6zM14 5h4v14h-4z" />
);
const SPEAKER = <path class="player-controls__fill" d="M3 9v6h4l5 5V4L7 9z" />;
const SOUND = <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />;
const MUTED = <path d="M16 9.5l5 5M21 9.5l-5 5" />;
const ENTER_FULL = <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />;
const EXIT_FULL = <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />;
const CAPTIONS = (
  <>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M10 10.5a2 2 0 1 0 0 3M16.5 10.5a2 2 0 1 0 0 3" />
  </>
);
const PIP = (
  <>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <rect class="player-controls__fill" x="12" y="12" width="7" height="5" />
  </>
);

export function seekLabel(currentTime: number, duration: number): string {
  return `${formatClock(currentTime)} of ${formatClock(duration)}`;
}

// The bar over the bottom of the video: play, seek, time, volume, subtitles,
// speed, picture-in-picture and full screen. Native ranges and buttons, so keyboards, screen readers
// and touch work as they do everywhere else (Decision #31).
export function PlayerControls({
  playing,
  currentTime,
  duration,
  volume,
  muted,
  fullscreen,
  canFullscreen,
  tracks,
  track,
  rate,
  pip,
  canPip,
  buffered,
  pieces = null,
  onPlayPause,
  onSeek,
  onVolume,
  onMute,
  onFullscreen,
  onTrack,
  onRate,
  onPip,
}: PlayerControlsProps) {
  const seekable = Number.isFinite(duration) && duration > 0;
  const mapId = useUniqueId('downloaded');
  const played = seekable ? Math.min(currentTime, duration) / duration : 0;
  const downloaded = pieces ? downloadedSpans(pieces) : null;
  // Top first: played, buffered, on disk, then the thin missing track.
  const layers = downloaded
    ? [
        spansGradient([[0, played]], 'var(--color-controls-fill)'),
        spansGradient(
          bufferedSpans(buffered, duration),
          'var(--color-controls-buffered)',
        ),
        spansGradient(downloaded, 'var(--color-controls-downloaded)'),
        'linear-gradient(var(--color-controls-track), var(--color-controls-track))',
      ].join(', ')
    : null;
  const silent = muted || volume === 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields; this names a set of media buttons, as the native controls do.
    <div class="player-controls" role="group" aria-label="Video controls">
      <input
        class={
          layers
            ? 'player-controls__seek player-controls__seek--map'
            : 'player-controls__seek'
        }
        type="range"
        aria-label="Seek"
        aria-valuetext={seekLabel(currentTime, duration)}
        aria-describedby={downloaded ? mapId : undefined}
        min={0}
        max={seekable ? duration : 0}
        step="any"
        value={seekable ? Math.min(currentTime, duration) : 0}
        disabled={!seekable}
        onInput={(event) => onSeek(Number(event.currentTarget.value))}
        style={{
          '--seek-fill': `${played * 100}%`,
          '--seek-layers': layers ?? undefined,
        }}
      />
      {downloaded && (
        // Read with the seek bar, not announced as it changes.
        <span id={mapId} class="visually-hidden">
          {downloadedText(downloaded, duration)}
        </span>
      )}
      <div class="player-controls__row">
        <button
          type="button"
          class="player-controls__button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={onPlayPause}
        >
          <Icon>{playing ? PAUSE : PLAY}</Icon>
        </button>
        <button
          type="button"
          class="player-controls__button"
          aria-label={silent ? 'Unmute' : 'Mute'}
          onClick={onMute}
        >
          <Icon>
            {SPEAKER}
            {silent ? MUTED : SOUND}
          </Icon>
        </button>
        <input
          class="player-controls__volume"
          type="range"
          aria-label="Volume"
          aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`}
          min={0}
          max={1}
          step={VOLUME_STEP}
          value={muted ? 0 : volume}
          onInput={(event) => onVolume(Number(event.currentTarget.value))}
          style={{ '--seek-fill': `${(muted ? 0 : volume) * 100}%` }}
        />
        <span class="player-controls__time">
          {formatClock(currentTime)}
          <span aria-hidden="true"> / </span>
          <span class="visually-hidden"> of </span>
          {formatClock(duration)}
        </span>
        <span class="player-controls__spacer" />
        {tracks.length > 0 && (
          <PlayerMenu
            label="Subtitles"
            value={String(track)}
            items={[
              { value: '-1', label: 'Off' },
              ...tracks.map((label, index) => ({
                value: String(index),
                label,
              })),
            ]}
            onSelect={(value) => onTrack(Number(value))}
          >
            <span
              class="player-controls__badge"
              data-on={track >= 0 || undefined}
            >
              <Icon>{CAPTIONS}</Icon>
            </span>
          </PlayerMenu>
        )}
        <PlayerMenu
          label="Speed"
          value={String(rate)}
          items={RATES.map((each) => ({
            value: String(each),
            label: rateLabel(each),
          }))}
          onSelect={(value) => onRate(Number(value))}
        >
          <span class="player-controls__rate">{`${rate}×`}</span>
        </PlayerMenu>
        {canPip && (
          <button
            type="button"
            class="player-controls__button"
            aria-label={pip ? 'Exit picture-in-picture' : 'Picture-in-picture'}
            onClick={onPip}
          >
            <Icon>{PIP}</Icon>
          </button>
        )}
        {canFullscreen && (
          <button
            type="button"
            class="player-controls__button"
            aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
            onClick={onFullscreen}
          >
            <Icon>{fullscreen ? EXIT_FULL : ENTER_FULL}</Icon>
          </button>
        )}
      </div>
    </div>
  );
}
