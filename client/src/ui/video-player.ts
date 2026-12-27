import { button, linkButton } from './button.js';
import { el } from './dom.js';

export interface VideoTrack {
  src: string;
  // BCP 47 code, or null when the file name has none.
  language: string | null;
  label: string;
}

export interface VideoPlayerOptions {
  title: string;
  // Left out in the gallery, which has no server to stream from.
  src?: string;
  tracks: VideoTrack[];
  // Where "Back to torrents" goes.
  backHref: string;
}

// `info` for passing states such as buffering; `warning` and `error` show
// as a status banner, `warning` while something still plays.
export type PlayerStatusTone = 'info' | 'warning' | 'error';

// A button after the status message, such as Retry.
export interface PlayerStatusAction {
  label: string;
  onClick(): void;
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

export interface VideoPlayer {
  element: HTMLElement;
  video: HTMLVideoElement;
  // A short line over the playback state, or null to clear it.
  setStatus(
    message: string | null,
    tone?: PlayerStatusTone,
    action?: PlayerStatusAction,
  ): void;
  setStats(text: string): void;
  // A warning that the download isn't keeping up (step 3.5), or null.
  setHealth(message: string | null): void;
  // The "Next: ..." countdown, or null to hide it.
  setUpNext(next: UpNext | null): void;
}

// The player view: a native <video> with controls, its subtitle tracks, a
// status line for buffering and errors, a buffer health warning, and the
// download's stats. Plain data
// in, elements out; player.ts wires it to the media events and the API.
export function videoPlayer({
  title,
  src,
  tracks,
  backHref,
}: VideoPlayerOptions): VideoPlayer {
  const video = el('video', {
    className: 'video-player__video',
    attrs: { controls: '', playsinline: '', preload: 'metadata' },
  });
  for (const track of tracks) {
    const attrs: Record<string, string> = {
      kind: 'subtitles',
      src: track.src,
      label: track.label,
    };
    if (track.language) attrs.srclang = track.language;
    video.append(el('track', { attrs }));
  }
  if (src) video.src = src;

  // role=status, so "Buffering" is announced without stealing focus.
  const status = el('p', {
    className: 'video-player__status',
    attrs: { role: 'status' },
  });
  status.hidden = true;
  // Its own status, so the warning is announced once when it appears, apart
  // from the buffering line and from the stats, which change every second.
  const health = el('p', {
    className: 'video-player__health status-banner',
    attrs: { role: 'status', 'data-tone': 'warning' },
  });
  health.hidden = true;
  const stats = el('p', { className: 'video-player__stats' });
  // Announced once, when it appears; the seconds left tick in their own
  // element, hidden from screen readers so they aren't read every second.
  const upNext = el('div', { className: 'video-player__next' });
  upNext.hidden = true;
  let upNextShown: UpNext | null = null;

  const element = el(
    'section',
    { className: 'video-player', attrs: { 'aria-label': `Playing ${title}` } },
    el(
      'div',
      { className: 'video-player__head' },
      linkButton({ label: 'Back to torrents', href: backHref }),
      el('h2', { className: 'video-player__title', text: title }),
    ),
    video,
    upNext,
    status,
    health,
    stats,
  );

  return {
    element,
    video,
    setStatus(message, tone = 'info', action) {
      status.replaceChildren(message ?? '');
      if (message !== null && action) {
        status.append(button({ label: action.label, onClick: action.onClick }));
      }
      status.className =
        tone === 'info'
          ? 'video-player__status'
          : 'video-player__status status-banner';
      status.dataset.tone = tone;
      status.hidden = message === null;
    },
    setStats(text) {
      stats.textContent = text;
    },
    setHealth(message) {
      // Only touched on a change, so screen readers don't hear it again.
      if (health.textContent === (message ?? '')) return;
      health.textContent = message ?? '';
      health.hidden = message === null;
    },
    setUpNext(next) {
      if (!next) {
        upNextShown = null;
        upNext.replaceChildren();
        upNext.hidden = true;
        return;
      }
      const countdown = `Starts in ${next.seconds} s`;
      if (upNextShown?.href === next.href) {
        const left = upNext.querySelector('.video-player__next-countdown');
        if (left) left.textContent = countdown;
        upNextShown = next;
        return;
      }
      upNextShown = next;
      const play = linkButton({
        label: 'Play now',
        href: next.href,
        variant: 'primary',
      });
      play.addEventListener('click', () => upNextShown?.onPlay());
      upNext.replaceChildren(
        el(
          'p',
          { className: 'video-player__next-title', attrs: { role: 'status' } },
          `Next: ${next.title}`,
        ),
        el('span', {
          className: 'video-player__next-countdown',
          text: countdown,
          attrs: { 'aria-hidden': 'true' },
        }),
        play,
        button({ label: 'Cancel', onClick: () => upNextShown?.onCancel() }),
      );
      upNext.hidden = false;
    },
  };
}
