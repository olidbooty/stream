import { type ComponentChild, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatClock } from '../format.js';
import {
  type ControlsState,
  PlayerControls,
  seekLabel,
} from './player-controls.js';
import { VideoPlayer } from './video-player.js';

const host = document.createElement('div');

// act() runs the effects too, where the media events and keys are wired.
function draw(content: ComponentChild): HTMLElement {
  if (!host.isConnected) document.body.append(host);
  act(() => render(content, host));
  return host.firstElementChild as HTMLElement;
}

afterEach(() => {
  render(null, host);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const STATE: ControlsState = {
  playing: false,
  currentTime: 65,
  duration: 3725,
  volume: 0.5,
  muted: false,
  fullscreen: false,
  canFullscreen: true,
  tracks: ['English', 'French'],
  track: -1,
  rate: 1,
  pip: false,
  canPip: true,
  buffered: [],
};

const actions = () => ({
  onPlayPause: vi.fn(),
  onSeek: vi.fn(),
  onVolume: vi.fn(),
  onMute: vi.fn(),
  onFullscreen: vi.fn(),
  onTrack: vi.fn(),
  onRate: vi.fn(),
  onPip: vi.fn(),
});

const button = (root: HTMLElement, name: string) =>
  root.querySelector(`button[aria-label="${name}"]`) as HTMLButtonElement;

describe('formatClock', () => {
  it('shows minutes and seconds, and hours when there are any', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65.9)).toBe('1:05');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(formatClock(Number.NaN)).toBe('0:00');
    expect(formatClock(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('PlayerControls', () => {
  it('names every control and reads out where the video is', () => {
    const root = draw(<PlayerControls {...STATE} {...actions()} />);
    expect(root.getAttribute('role')).toBe('group');
    expect(root.getAttribute('aria-label')).toBe('Video controls');
    for (const name of ['Play', 'Mute', 'Full screen']) {
      expect(button(root, name)).not.toBeNull();
    }
    const seek = root.querySelector('[aria-label="Seek"]') as HTMLInputElement;
    expect(seek.max).toBe('3725');
    expect(seek.value).toBe('65');
    expect(seek.getAttribute('aria-valuetext')).toBe('1:05 of 1:02:05');
    expect(seekLabel(65, 3725)).toBe('1:05 of 1:02:05');
    const volume = root.querySelector(
      '[aria-label="Volume"]',
    ) as HTMLInputElement;
    expect(volume.value).toBe('0.5');
    expect(volume.getAttribute('aria-valuetext')).toBe('50%');
    expect(root.querySelector('.player-controls__time')?.textContent).toBe(
      '1:05 /  of 1:02:05',
    );
  });

  it('turns its buttons into Pause, Unmute and Exit full screen', () => {
    const root = draw(
      <PlayerControls {...STATE} {...actions()} playing muted fullscreen />,
    );
    expect(button(root, 'Pause')).not.toBeNull();
    expect(button(root, 'Unmute')).not.toBeNull();
    expect(button(root, 'Exit full screen')).not.toBeNull();
    const volume = root.querySelector(
      '[aria-label="Volume"]',
    ) as HTMLInputElement;
    expect(volume.value).toBe('0');
  });

  it('turns the seek bar off until the length is known', () => {
    const root = draw(
      <PlayerControls {...STATE} {...actions()} duration={Number.NaN} />,
    );
    const seek = root.querySelector('[aria-label="Seek"]') as HTMLInputElement;
    expect(seek.disabled).toBe(true);
    expect(seek.getAttribute('aria-valuetext')).toBe('1:05 of 0:00');
  });

  it('calls back from each control', () => {
    const calls = actions();
    const root = draw(<PlayerControls {...STATE} {...calls} />);
    button(root, 'Play').click();
    button(root, 'Mute').click();
    button(root, 'Full screen').click();
    const seek = root.querySelector('[aria-label="Seek"]') as HTMLInputElement;
    seek.value = '100';
    seek.dispatchEvent(new Event('input', { bubbles: true }));
    const volume = root.querySelector(
      '[aria-label="Volume"]',
    ) as HTMLInputElement;
    volume.value = '0.25';
    volume.dispatchEvent(new Event('input', { bubbles: true }));
    const subtitles = button(root, 'Subtitles');
    subtitles.click();
    const items = [
      ...root.querySelectorAll<HTMLElement>(
        '[aria-label="Subtitles"] ~ [role="menu"] [role="menuitemradio"]',
      ),
    ];
    expect(items.map((item) => item.textContent)).toEqual([
      'Off',
      'English',
      'French',
    ]);
    items[2].click();
    button(root, 'Speed').click();
    (
      root.querySelector(
        '[role="menuitemradio"][data-value="1.5"]',
      ) as HTMLElement
    ).click();
    button(root, 'Picture-in-picture').click();
    expect(calls.onPlayPause).toHaveBeenCalledOnce();
    expect(calls.onMute).toHaveBeenCalledOnce();
    expect(calls.onFullscreen).toHaveBeenCalledOnce();
    expect(calls.onSeek).toHaveBeenCalledWith(100);
    expect(calls.onVolume).toHaveBeenCalledWith(0.25);
    expect(calls.onTrack).toHaveBeenCalledWith(1);
    expect(calls.onRate).toHaveBeenCalledWith(1.5);
    expect(calls.onPip).toHaveBeenCalledOnce();
  });

  // Step 3.7: the WAI-ARIA menu button pattern.
  it('opens a menu on the checked item, moves with the arrows and closes', () => {
    const calls = actions();
    const root = draw(<PlayerControls {...STATE} {...calls} track={0} />);
    const subtitles = button(root, 'Subtitles');
    expect(subtitles.getAttribute('aria-haspopup')).toBe('menu');
    expect(subtitles.getAttribute('aria-expanded')).toBe('false');
    act(() => subtitles.click());
    expect(subtitles.getAttribute('aria-expanded')).toBe('true');
    const menu = root.querySelector(
      `#${subtitles.getAttribute('aria-controls')}`,
    ) as HTMLElement;
    expect(menu.getAttribute('role')).toBe('menu');
    expect(menu.hidden).toBe(false);
    const english = menu.querySelector('[data-value="0"]') as HTMLElement;
    expect(english.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(english);
    const key = (name: string) => {
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: name, bubbles: true }),
      );
    };
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('French');
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('Off');
    key('End');
    expect(document.activeElement?.textContent).toBe('French');
    act(() => key('Escape'));
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(subtitles);
    expect(calls.onTrack).not.toHaveBeenCalled();
    act(() => subtitles.click());
    act(() => key('Enter'));
    expect(calls.onTrack).toHaveBeenCalledWith(0);
    expect(menu.hidden).toBe(true);
  });

  it('shows the speed and leaves out picture-in-picture where none', () => {
    const root = draw(
      <PlayerControls {...STATE} {...actions()} rate={1.25} canPip={false} />,
    );
    expect(button(root, 'Speed').textContent).toBe('1.25×');
    expect(button(root, 'Picture-in-picture')).toBeNull();
    const labels = [
      ...root.querySelectorAll('[aria-label="Speed"] ~ [role="menu"] *'),
    ].map((item) => item.textContent);
    expect(labels).toEqual(['0.5×', '0.75×', 'Normal', '1.25×', '1.5×', '2×']);
  });

  it('leaves out the subtitles without tracks, and full screen where none', () => {
    const root = draw(
      <PlayerControls
        {...STATE}
        {...actions()}
        tracks={[]}
        canFullscreen={false}
      />,
    );
    expect(button(root, 'Subtitles')).toBeNull();
    expect(button(root, 'Full screen')).toBeNull();
  });
});

// A <video> as far as the controls read it; jsdom's never loads.
function fakeMedia(video: HTMLVideoElement) {
  let paused = true;
  let time = 0;
  Object.defineProperty(video, 'paused', { get: () => paused });
  Object.defineProperty(video, 'duration', { value: 100 });
  Object.defineProperty(video, 'currentTime', {
    get: () => time,
    set: (value: number) => {
      time = value;
    },
  });
  video.play = vi.fn(() => {
    paused = false;
    video.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  video.pause = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event('pause'));
  });
  return { time: () => time };
}

function press(key: string, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe('VideoPlayer controls (step 3.6)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  function playerWith(props = {}) {
    const element = draw(
      <VideoPlayer title="x" tracks={[]} backHref="#" {...props} />,
    );
    const video = element.querySelector('video') as HTMLVideoElement;
    const media = fakeMedia(video);
    video.dispatchEvent(new Event('durationchange'));
    return { element, video, media };
  }

  it('plays and pauses from the button, a click on the video and the keys', () => {
    const { element, video } = playerWith();
    button(element, 'Play').click();
    expect(video.play).toHaveBeenCalledOnce();
    expect(button(element, 'Pause')).not.toBeNull();
    video.click();
    expect(video.pause).toHaveBeenCalledOnce();
    expect(press(' ').defaultPrevented).toBe(true);
    expect(video.play).toHaveBeenCalledTimes(2);
    press('k');
    expect(video.pause).toHaveBeenCalledTimes(2);
  });

  it('seeks with the arrows, j and l, Home, End and the number keys', () => {
    const { media } = playerWith();
    press('ArrowRight');
    expect(media.time()).toBe(5);
    press('l');
    expect(media.time()).toBe(15);
    press('j');
    press('ArrowLeft');
    expect(media.time()).toBe(0);
    press('End');
    expect(media.time()).toBe(100);
    press('Home');
    expect(media.time()).toBe(0);
    press('4');
    expect(media.time()).toBe(40);
  });

  it('changes the speed with > and <, within the menu’s speeds', () => {
    const { video } = playerWith();
    press('>');
    expect(video.playbackRate).toBe(1.25);
    press('<');
    press('<');
    press('<');
    expect(video.playbackRate).toBe(0.5);
    press('<');
    expect(video.playbackRate).toBe(0.5);
  });

  it('gives the Media Session the title and its play and seek actions', () => {
    const handlers = new Map<string, MediaSessionActionHandler | null>();
    const session = {
      metadata: null as unknown,
      setActionHandler: (
        action: string,
        handler: MediaSessionActionHandler | null,
      ) => void handlers.set(action, handler),
      setPositionState: vi.fn(),
    };
    Object.defineProperty(navigator, 'mediaSession', {
      value: session,
      configurable: true,
    });
    vi.stubGlobal(
      'MediaMetadata',
      class {
        title: string;
        constructor(init: { title: string }) {
          this.title = init.title;
        }
      },
    );
    const { video, media } = playerWith({ title: 'Show S01E01' });
    expect((session.metadata as { title: string }).title).toBe('Show S01E01');
    handlers.get('play')?.({ action: 'play' });
    expect(video.play).toHaveBeenCalledOnce();
    handlers.get('seekforward')?.({ action: 'seekforward' });
    expect(media.time()).toBe(10);
    handlers.get('seekto')?.({ action: 'seekto', seekTime: 42 });
    expect(media.time()).toBe(42);
    act(() => render(null, host));
    expect(session.metadata).toBeNull();
    expect(handlers.get('play')).toBeNull();
    // @ts-expect-error: back to jsdom's own.
    delete navigator.mediaSession;
    vi.unstubAllGlobals();
  });

  it('turns the volume with Up and Down, and mutes with m', () => {
    const { video } = playerWith();
    press('ArrowDown');
    expect(video.volume).toBeCloseTo(0.95);
    press('ArrowUp');
    press('ArrowUp');
    expect(video.volume).toBe(1);
    press('m');
    expect(video.muted).toBe(true);
    press('m');
    expect(video.muted).toBe(false);
  });

  it('leaves keys alone in fields, dialogs and on buttons', () => {
    const { element, video, media } = playerWith();
    const field = document.createElement('input');
    document.body.append(field);
    expect(press('k', field).defaultPrevented).toBe(false);
    const dialog = document.createElement('dialog');
    const inside = document.createElement('button');
    dialog.append(inside);
    document.body.append(dialog);
    expect(press('ArrowRight', inside).defaultPrevented).toBe(false);
    // Space presses a focused button instead.
    expect(press(' ', button(element, 'Mute')).defaultPrevented).toBe(false);
    expect(press('k', button(element, 'Mute')).defaultPrevented).toBe(true);
    expect(video.play).toHaveBeenCalledOnce();
    // The seek bar's arrows seek 5 s, as everywhere else.
    const seek = element.querySelector('[aria-label="Seek"]') as HTMLElement;
    expect(press('ArrowUp', seek).defaultPrevented).toBe(true);
    expect(media.time()).toBe(5);
    expect(press('PageUp', seek).defaultPrevented).toBe(true);
    expect(media.time()).toBe(15);
    // The volume bar keeps its own arrows.
    const volume = element.querySelector(
      '[aria-label="Volume"]',
    ) as HTMLElement;
    expect(press('ArrowUp', volume).defaultPrevented).toBe(false);
  });

  it('goes full screen with the button, f and a double click', async () => {
    Object.defineProperty(document, 'fullscreenEnabled', {
      value: true,
      configurable: true,
    });
    const target = document.createElement('div');
    const request = vi.fn(() => Promise.resolve());
    target.requestFullscreen = request;
    const { element, video } = playerWith({
      fullscreenTarget: () => target,
    });
    video.dispatchEvent(new Event('durationchange'));
    button(element, 'Full screen').click();
    press('f');
    video.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(request).toHaveBeenCalledTimes(3);
    // @ts-expect-error: back to jsdom's own.
    delete document.fullscreenEnabled;
  });

  it('switches to the browser controls and back', async () => {
    const onChange = vi.fn();
    const { element, video } = playerWith({
      onNativeControlsChange: onChange,
    });
    const toggle = element.querySelector(
      '.video-player__switch',
    ) as HTMLButtonElement;
    expect(toggle.textContent).toBe('Use the browser’s controls');
    toggle.click();
    expect(onChange).toHaveBeenCalledWith(true);
    draw(
      <VideoPlayer
        title="x"
        tracks={[]}
        backHref="#"
        nativeControls
        onNativeControlsChange={onChange}
      />,
    );
    expect(video.hasAttribute('controls')).toBe(true);
    expect(element.querySelector('.player-controls')).toBeNull();
    expect(toggle.textContent).toBe('Use stream’s controls');
    // No shortcuts on top of the browser's.
    expect(press('k').defaultPrevented).toBe(false);
  });
});
