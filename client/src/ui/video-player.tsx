import { Fragment, type Ref } from 'preact';
import { useCallback, useRef } from 'preact/hooks';
import { Button, LinkButton } from './button.js';
import { PlayerControls } from './player-controls.js';
import { useVideoControls } from './use-video-controls.js';

export interface VideoTrack {
  src: string;
  // BCP 47 code, or null when the file name has none.
  language: string | null;
  label: string;
}

// `info` for passing states such as buffering; `warning` and `error` show
// as a status banner, `warning` while something still plays.
export type PlayerStatusTone = 'info' | 'warning' | 'error';

// A button after the status message, such as Retry.
export interface PlayerStatusAction {
  label: string;
  onClick(): void;
}

// A short line over the playback state.
export interface PlayerStatus {
  message: string;
  tone?: PlayerStatusTone;
  action?: PlayerStatusAction;
}

// The episode offered once the video ends (step 3.15), with how many seconds
// are left before it starts.
export interface UpNext {
  title: string;
  href: string;
  seconds: number;
  // Play now was pressed. It is a link to href, so the page goes there too.
  onPlay(): void;
  onCancel(): void;
}

export interface VideoPlayerProps {
  title: string;
  // Left out in the gallery, which has no server to stream from.
  src?: string;
  tracks: VideoTrack[];
  // Where "Back to torrents" goes.
  backHref: string;
  status?: PlayerStatus | null;
  stats?: string;
  // A warning that the download isn't keeping up (step 3.5).
  health?: string | null;
  // The "Next: ..." countdown.
  upNext?: UpNext | null;
  videoRef?: Ref<HTMLVideoElement>;
  // Step 3.6: the browser's own controls instead of ours, kept as a way
  // back until the parity check of step 3.10 passes.
  nativeControls?: boolean;
  // Offers the switch between the two when given.
  onNativeControlsChange?(native: boolean): void;
  // What goes full screen: the page's player element, which stays while
  // one episode gives way to the next. The player's own section otherwise.
  fullscreenTarget?: () => HTMLElement | null;
  // Step 3.9: the file's parts on disk, for the seek bar.
  pieces?: number[] | null;
}

function setRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

function Status({ status }: { status: PlayerStatus | null }) {
  const tone = status?.tone ?? 'info';
  return (
    // role=status, so "Buffering" is announced without stealing focus.
    <p
      class={
        tone === 'info'
          ? 'video-player__status'
          : 'video-player__status status-banner'
      }
      role="status"
      data-tone={status ? tone : undefined}
      hidden={status === null}
    >
      {status?.message ?? ''}
      {status?.action && (
        <Button onClick={status.action.onClick}>{status.action.label}</Button>
      )}
    </p>
  );
}

// Announced once, when it appears; the seconds left tick in their own
// element, hidden from screen readers so they aren't read every second.
function UpNextPanel({ next }: { next: UpNext | null }) {
  return (
    <div class="video-player__next" hidden={next === null}>
      {next && (
        // Keyed, so a different episode is announced afresh.
        <Fragment key={next.href}>
          <p class="video-player__next-title" role="status">
            {`Next: ${next.title}`}
          </p>
          <span class="video-player__next-countdown" aria-hidden="true">
            {`Starts in ${next.seconds} s`}
          </span>
          <LinkButton variant="primary" href={next.href} onClick={next.onPlay}>
            Play now
          </LinkButton>
          <Button onClick={next.onCancel}>Cancel</Button>
        </Fragment>
      )}
    </div>
  );
}

// The player view: a <video> with our controls over it (step 3.6), or the
// browser's own, its subtitle tracks, a status line for buffering and
// errors, a buffer health warning, and the download's stats. Plain data in,
// elements out; player.tsx wires it to the media events and the API.
export function VideoPlayer({
  title,
  src,
  tracks,
  backHref,
  status = null,
  stats = '',
  health = null,
  upNext = null,
  videoRef,
  nativeControls = false,
  onNativeControlsChange,
  fullscreenTarget,
  pieces = null,
}: VideoPlayerProps) {
  const section = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const attachVideo = useCallback(
    (node: HTMLVideoElement | null) => {
      video.current = node;
      setRef(videoRef, node);
    },
    [videoRef],
  );
  const target = fullscreenTarget ?? (() => section.current);
  const controls = useVideoControls(video, target, !nativeControls, title);
  const custom = !nativeControls;
  return (
    <section
      ref={section}
      class="video-player"
      aria-label={`Playing ${title}`}
      data-idle={custom && controls.idle ? 'true' : undefined}
    >
      <div class="video-player__head">
        <LinkButton href={backHref}>Back to torrents</LinkButton>
        <h2 class="video-player__title">{title}</h2>
      </div>
      <div
        class="video-player__stage"
        onPointerMove={custom ? controls.wake : undefined}
        onFocusIn={custom ? controls.wake : undefined}
      >
        {/* biome-ignore lint/a11y/useMediaCaption: the tracks are the subtitles that come with the video, when it has any. */}
        <video
          ref={attachVideo}
          class="video-player__video"
          controls={nativeControls}
          playsInline
          preload="metadata"
          src={src}
          onClick={custom ? controls.actions.onPlayPause : undefined}
          onDblClick={custom ? controls.actions.onFullscreen : undefined}
        >
          {tracks.map((track) => (
            <track
              key={track.src}
              kind="subtitles"
              src={track.src}
              label={track.label}
              srclang={track.language ?? undefined}
            />
          ))}
        </video>
        {custom && (
          <PlayerControls
            {...controls.state}
            {...controls.actions}
            pieces={pieces}
          />
        )}
      </div>
      {/* Under the video, or over it in full screen. */}
      <div class="video-player__notices">
        <UpNextPanel next={upNext} />
        <Status status={status} />
        {/* Its own status, so the warning is announced once when it
            appears, apart from the buffering line and from the stats, which
            change every second. Preact only touches it on a change. */}
        <p
          class="video-player__health status-banner"
          role="status"
          data-tone="warning"
          hidden={health === null}
        >
          {health ?? ''}
        </p>
      </div>
      <div class="video-player__foot">
        <p class="video-player__stats">{stats}</p>
        {onNativeControlsChange && (
          <button
            type="button"
            class="video-player__switch"
            onClick={() => onNativeControlsChange(!nativeControls)}
          >
            {nativeControls
              ? 'Use stream’s controls'
              : 'Use the browser’s controls'}
          </button>
        )}
      </div>
    </section>
  );
}
