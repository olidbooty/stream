import type { ComponentChildren } from 'preact';
import { formatClock } from '../format.js';
import { useUniqueId } from './dom.js';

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
}

export interface ControlsActions {
  onPlayPause(): void;
  onSeek(seconds: number): void;
  onVolume(volume: number): void;
  onMute(): void;
  onFullscreen(): void;
  onTrack(index: number): void;
}

export type PlayerControlsProps = ControlsState & ControlsActions;

// The seek bar's own keys, as data for the keyboard handler: arrows move
// 5 s, Page Up and Down 10 s (step 3.6).
export const SEEK_STEP = 5;
export const SEEK_PAGE = 10;
export const VOLUME_STEP = 0.05;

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

export function seekLabel(currentTime: number, duration: number): string {
  return `${formatClock(currentTime)} of ${formatClock(duration)}`;
}

// The bar over the bottom of the video: play, seek, time, volume, subtitles
// and full screen. Native ranges and buttons, so keyboards, screen readers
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
  onPlayPause,
  onSeek,
  onVolume,
  onMute,
  onFullscreen,
  onTrack,
}: PlayerControlsProps) {
  const subtitlesId = useUniqueId('subtitles');
  const seekable = Number.isFinite(duration) && duration > 0;
  const silent = muted || volume === 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields; this names a set of media buttons, as the native controls do.
    <div class="player-controls" role="group" aria-label="Video controls">
      <input
        class="player-controls__seek"
        type="range"
        aria-label="Seek"
        aria-valuetext={seekLabel(currentTime, duration)}
        min={0}
        max={seekable ? duration : 0}
        step="any"
        value={seekable ? Math.min(currentTime, duration) : 0}
        disabled={!seekable}
        onInput={(event) => onSeek(Number(event.currentTarget.value))}
        style={{
          '--seek-fill': seekable
            ? `${(Math.min(currentTime, duration) / duration) * 100}%`
            : '0%',
        }}
      />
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
          <>
            <label class="visually-hidden" for={subtitlesId}>
              Subtitles
            </label>
            <select
              id={subtitlesId}
              class="player-controls__select"
              value={String(track)}
              onChange={(event) => onTrack(Number(event.currentTarget.value))}
            >
              <option value="-1">Subtitles off</option>
              {tracks.map((label, index) => (
                // Labels can repeat (two English files), the order can't.
                <option key={index} value={String(index)}>
                  {label}
                </option>
              ))}
            </select>
          </>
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
