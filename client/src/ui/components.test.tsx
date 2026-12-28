import { type ComponentChild, render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sampleDetail, sampleSummary } from '../sample-data.js';
import { Button, LinkButton } from './button.js';
import { confirmDialog } from './confirm-dialog.js';
import { Field } from './field.js';
import { FileList } from './file-list.js';
import { ProgressBar } from './progress-bar.js';
import { StateBadge } from './state-badge.js';
import { StatusBanner } from './status-banner.js';
import { TorrentRow, type TorrentRowProps } from './torrent-row.js';
import { VideoPlayer, type VideoPlayerProps } from './video-player.js';

const host = document.createElement('div');

// Renders into the same host each time, so a second call updates the first
// render, as a page module's render() does.
function draw(content: ComponentChild): HTMLElement {
  if (!host.isConnected) document.body.append(host);
  render(content, host);
  return host.firstElementChild as HTMLElement;
}

afterEach(() => {
  render(null, host);
  document.body.replaceChildren();
});

describe('Button', () => {
  it('renders a typed button with its variant and click handler', () => {
    const onClick = vi.fn();
    const b = draw(
      <Button variant="danger" onClick={onClick}>
        Remove
      </Button>,
    ) as HTMLButtonElement;
    expect(b.type).toBe('button');
    expect(b.className).toBe('button button--danger');
    expect(b.textContent).toBe('Remove');
    b.click();
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('can submit a form', () => {
    const b = draw(<Button type="submit">Add</Button>) as HTMLButtonElement;
    expect(b.type).toBe('submit');
  });
});

describe('Field', () => {
  it('labels the input and wires up help and error text', () => {
    const field = (error: string | null) =>
      draw(
        <Field
          label="Name"
          help="Any name"
          type="text"
          name="n"
          error={error}
        />,
      );
    const f = field(null);
    const input = f.querySelector('input')!;
    const help = f.querySelector('.field__help')!;
    const error = f.querySelector('.field__error') as HTMLElement;
    expect(f.querySelector('label')?.htmlFor).toBe(input.id);
    expect(input.className).toBe('field__input');
    expect(input.getAttribute('aria-describedby')).toBe(help.id);
    expect(error.hidden).toBe(true);

    field('Too long');
    expect(error.textContent).toBe('Too long');
    expect(error.hidden).toBe(false);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(
      `${help.id} ${error.id}`,
    );

    field(null);
    expect(error.hidden).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(input.getAttribute('aria-describedby')).toBe(help.id);
  });

  it('has no aria-describedby without help or an error', () => {
    const input = draw(
      <Field label="Name" type="text" name="n" />,
    ).querySelector('input')!;
    expect(input.hasAttribute('aria-describedby')).toBe(false);
  });
});

describe('StateBadge', () => {
  it('shows the label and tone', () => {
    const badge = draw(<StateBadge tone="checking" label="Checking files" />);
    expect(badge.textContent).toBe('Checking files');
    expect(badge.dataset.tone).toBe('checking');
  });
});

describe('ProgressBar', () => {
  it('is a labelled native progress element', () => {
    const bar = draw(
      <ProgressBar label="Download progress" fraction={0.255} />,
    ) as HTMLProgressElement;
    expect(bar.max).toBe(1);
    expect(bar.value).toBe(0.255);
    expect(bar.getAttribute('aria-label')).toBe('Download progress');
    expect(bar.textContent).toBe('25.5%');
  });
});

describe('StatusBanner', () => {
  it('is hidden without a message', () => {
    const banner = draw(<StatusBanner message={null} />);
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.hidden).toBe(true);
    draw(<StatusBanner message="Connection lost" />);
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toBe('Connection lost');
    draw(<StatusBanner message={null} />);
    expect(banner.hidden).toBe(true);
    expect(banner.textContent).toBe('');
  });

  it('can be a warning', () => {
    const banner = draw(<StatusBanner message="Full" tone="warning" />);
    expect(banner.dataset.tone).toBe('warning');
  });
});

describe('confirmDialog', () => {
  // jsdom has no showModal() or close(); stand in for the browser's.
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  });

  function buttons() {
    const dialog = document.querySelector('dialog')!;
    const [cancel, confirm] = dialog.querySelectorAll('button');
    return { dialog, cancel, confirm };
  }

  it('resolves true when confirmed and removes itself', async () => {
    const result = confirmDialog(document.body, {
      message: 'Remove Sintel?',
      confirmLabel: 'Remove',
    });
    const { dialog, cancel, confirm } = buttons();
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Remove Sintel?');
    expect(document.activeElement).toBe(cancel);
    expect(confirm.textContent).toBe('Remove');

    confirm.click();

    await expect(result).resolves.toBe(true);
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('resolves false on Cancel', async () => {
    const result = confirmDialog(document.body, {
      message: 'Remove?',
      confirmLabel: 'Remove',
    });
    buttons().cancel.click();
    await expect(result).resolves.toBe(false);
  });

  it('resolves false when the dialog is closed another way, e.g. Escape', async () => {
    const result = confirmDialog(document.body, {
      message: 'Remove?',
      confirmLabel: 'Remove',
    });
    buttons().dialog.close();
    await expect(result).resolves.toBe(false);
    expect(document.querySelector('dialog')).toBeNull();
  });
});

describe('LinkButton', () => {
  it('renders a link styled as a button', () => {
    const link = draw(
      <LinkButton href="#play/x/1" variant="primary">
        Play
      </LinkButton>,
    );
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('#play/x/1');
    expect(link.className).toBe('button button--primary');
  });
});

describe('TorrentRow', () => {
  const props: TorrentRowProps = {
    torrent: sampleSummary(),
    expanded: false,
    onToggle: () => {},
    onRemove: () => {},
    onRetry: () => {},
    onTogglePause: () => {},
  };

  it('shows the torrent with Play, Pause and Remove', () => {
    const row = draw(<TorrentRow {...props} />);
    const torrent = sampleSummary();
    expect(row.dataset.infoHash).toBe(torrent.infoHash);
    expect(row.dataset.state).toBe('downloading');
    expect(row.querySelector('.torrent__name')?.textContent).toBe(torrent.name);
    const visible = [...row.querySelectorAll<HTMLElement>('.button')]
      .filter((b) => !b.hidden)
      .map((b) => b.textContent);
    expect(visible).toEqual(['Play', 'Pause', 'Remove']);
  });

  it('opens its files and keeps its elements as it updates', () => {
    const onToggle = vi.fn();
    const row = draw(<TorrentRow {...props} onToggle={onToggle} />);
    const toggle = row.querySelector('.torrent__toggle') as HTMLElement;
    const files = row.querySelector('.torrent__files') as HTMLElement;
    const details = row.querySelector(
      '.torrent__inside-details',
    ) as HTMLElement;
    expect(toggle.getAttribute('aria-controls')).toBe(
      `${details.id} ${files.id}`,
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(files.hidden).toBe(true);
    toggle.click();
    expect(onToggle).toHaveBeenCalledOnce();

    draw(
      <TorrentRow
        {...props}
        torrent={sampleSummary({ progress: 0.9 })}
        expanded
        files={<p>Files</p>}
      />,
    );
    expect(row.querySelector('.torrent__toggle')).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(files.hidden).toBe(false);
    expect(files.textContent).toBe('Files');
  });

  it('shows one line of facts and short warnings until it is opened', () => {
    const inspection = {
      warnings: [
        {
          kind: 'program' as const,
          level: 'warning' as const,
          short: 'Contains a program',
          message: 'Contains a program: a.exe.',
        },
      ],
      mainVideos: 1,
      video: sampleSummary().inspection?.video ?? null,
    };
    const onToggle = vi.fn();
    const row = draw(
      <TorrentRow
        {...props}
        onToggle={onToggle}
        torrent={sampleSummary({ inspection })}
      />,
    );
    const warning = row.querySelector('.torrent__warning');
    expect(warning?.textContent).toBe('⚠ Warning: Contains a program');
    expect(row.querySelector('.torrent__summary')?.textContent).toBe(
      '1080p · H.264 · 15 min…',
    );
    const details = row.querySelector<HTMLElement>('.torrent__inside-details');
    expect(details?.hidden).toBe(true);
    expect(details?.textContent).toBe('Audio: English (AAC stereo)');

    // "…" opens the same area as the name.
    const more = row.querySelector<HTMLButtonElement>('.torrent__more');
    expect(more?.getAttribute('aria-label')).toBe(
      'Show more: sound, subtitles and files',
    );
    expect(more?.getAttribute('aria-controls')).toBe(
      row.querySelector('.torrent__toggle')?.getAttribute('aria-controls'),
    );
    more?.click();
    expect(onToggle).toHaveBeenCalledOnce();

    draw(
      <TorrentRow
        {...props}
        expanded
        torrent={sampleSummary({ inspection })}
      />,
    );
    expect(warning?.textContent).toBe('⚠ Warning: Contains a program: a.exe.');
    expect(details?.hidden).toBe(false);
    expect(more?.textContent).toBe('Less');
    expect(more?.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps "…" before there are any facts', () => {
    const row = draw(
      <TorrentRow {...props} torrent={sampleSummary({ inspection: null })} />,
    );
    expect(row.querySelector('.torrent__fact')).toBeNull();
    expect(row.querySelector('.torrent__more')?.textContent).toBe('…');
  });

  it('shows no facts for a failed torrent', () => {
    const row = draw(
      <TorrentRow {...props} torrent={sampleSummary({ state: 'error' })} />,
    );
    expect(row.querySelector('.torrent__fact')).toBeNull();
    expect(row.querySelector('.torrent__warning')).toBeNull();
  });

  it('offers Retry for a failed torrent and shows an action error', () => {
    const row = draw(
      <TorrentRow
        {...props}
        torrent={sampleSummary({ state: 'error', errorMessage: 'Broken' })}
        actionError="Couldn't retry"
      />,
    );
    const visible = [...row.querySelectorAll<HTMLElement>('.button')]
      .filter((b) => !b.hidden)
      .map((b) => b.textContent);
    expect(visible).toEqual(['Retry', 'Remove']);
    expect(row.textContent).toContain('Broken');
    expect(row.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't retry",
    );
  });
});

describe('VideoPlayer', () => {
  const base: VideoPlayerProps = { title: 'x', tracks: [], backHref: '#' };

  it('renders the video, its tracks, a back link and a hidden status', () => {
    const element = draw(
      <VideoPlayer
        title="Sintel.mp4"
        src="/stream"
        tracks={[
          { src: '/en.vtt', language: 'en', label: 'English' },
          { src: '/subs.vtt', language: null, label: 'Subtitles' },
        ]}
        backHref="#"
      />,
    );
    const video = element.querySelector('video')!;
    expect(video.getAttribute('src')).toBe('/stream');
    // Step 3.6: our controls, not the browser's.
    expect(video.hasAttribute('controls')).toBe(false);
    expect(element.querySelector('.player-controls')).not.toBeNull();
    expect(video.getAttribute('preload')).toBe('metadata');
    const tracks = [...video.querySelectorAll('track')];
    expect(tracks.map((t) => t.getAttribute('srclang'))).toEqual(['en', null]);
    expect(tracks.map((t) => t.getAttribute('kind'))).toEqual([
      'subtitles',
      'subtitles',
    ]);
    expect(element.querySelector('a')?.getAttribute('href')).toBe('#');
    expect(element.querySelector('h2')?.textContent).toBe('Sintel.mp4');
    const status = element.querySelector(
      '.video-player__status',
    ) as HTMLElement;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.hidden).toBe(true);

    draw(
      <VideoPlayer {...base} status={{ message: 'Broken', tone: 'error' }} />,
    );
    expect(status.hidden).toBe(false);
    expect(status.dataset.tone).toBe('error');
    expect(status.className).toBe('video-player__status status-banner');

    const onClick = vi.fn();
    draw(
      <VideoPlayer
        {...base}
        status={{ message: 'Cut off', action: { label: 'Retry', onClick } }}
      />,
    );
    expect(status.className).toBe('video-player__status');
    status.querySelector('button')?.click();
    expect(onClick).toHaveBeenCalledOnce();

    draw(<VideoPlayer {...base} status={null} />);
    expect(status.hidden).toBe(true);
  });

  it('shows and hides the buffer health warning as its own status', () => {
    const element = draw(<VideoPlayer {...base} />);
    const health = element.querySelector(
      '.video-player__health',
    ) as HTMLElement;
    expect(health.hidden).toBe(true);
    expect(health.getAttribute('role')).toBe('status');
    draw(<VideoPlayer {...base} health="Slow" />);
    expect(health.hidden).toBe(false);
    expect(health.textContent).toBe('Slow');
    const text = health.firstChild;
    // The same message again leaves the node alone, so it isn't re-announced.
    draw(<VideoPlayer {...base} health="Slow" stats="1 s" />);
    expect(health.firstChild).toBe(text);
    draw(<VideoPlayer {...base} health={null} />);
    expect(health.hidden).toBe(true);
  });

  it('counts down to the next episode, announcing it once', () => {
    const next = {
      title: 'Show S01E02',
      href: '#play/x/2',
      seconds: 10,
      onPlay: vi.fn(),
      onCancel: vi.fn(),
    };
    const element = draw(<VideoPlayer {...base} upNext={next} />);
    const panel = element.querySelector('.video-player__next') as HTMLElement;
    const title = panel.querySelector('[role="status"]');
    expect(panel.hidden).toBe(false);
    expect(title?.textContent).toBe('Next: Show S01E02');
    draw(<VideoPlayer {...base} upNext={{ ...next, seconds: 9 }} />);
    expect(panel.querySelector('[role="status"]')).toBe(title);
    expect(
      panel.querySelector('.video-player__next-countdown')?.textContent,
    ).toBe('Starts in 9 s');
    const [play, cancel] = panel.querySelectorAll<HTMLElement>('.button');
    expect(play.getAttribute('href')).toBe('#play/x/2');
    cancel.click();
    expect(next.onCancel).toHaveBeenCalledOnce();
    draw(<VideoPlayer {...base} upNext={null} />);
    expect(panel.hidden).toBe(true);
    expect(panel.childElementCount).toBe(0);
  });

  it('has no source without one', () => {
    const video = draw(<VideoPlayer {...base} />).querySelector('video')!;
    expect(video.hasAttribute('src')).toBe(false);
  });
});

describe('FileList', () => {
  // Step 3.14: an episode leads with its show, season and episode.
  it('names an episode above its path, and shows other files by path', () => {
    const detail = sampleDetail();
    const [subtitle, video] = detail.files ?? [];
    const episode = {
      show: 'Made Up Show',
      season: 1,
      episode: 2,
      lastEpisode: 2,
      name: 'Title',
      title: 'Made Up Show S01E02 - Title',
    };
    const list = draw(
      <FileList
        detail={{ ...detail, files: [subtitle, { ...video, episode }] }}
      />,
    );
    const [plain, named] = list.querySelectorAll('.file-list__item');
    expect(plain.querySelector('.file-list__path')?.textContent).toBe(
      subtitle.path,
    );
    expect(plain.querySelector('.file-list__episode')).toBeNull();
    expect(named.querySelector('.file-list__episode')?.textContent).toBe(
      'Made Up Show S01E02 - Title',
    );
    expect(named.querySelector('.file-list__path')?.textContent).toBe(
      video.path,
    );
  });
});
