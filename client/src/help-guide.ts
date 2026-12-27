import { button } from './ui/button.js';
import { el, uniqueId } from './ui/dom.js';

// Step 2.8: a short guide to using the page, in a dialog that the Help
// button in the header opens and closes. It is static text, so it works
// with the server down too.

interface Section {
  heading: string;
  items: string[];
}

export const HELP_SECTIONS: Section[] = [
  {
    heading: 'Add a torrent',
    items: [
      'Paste a magnet link and press Add magnet, or choose a .torrent file and press Upload.',
      'It appears in the list straight away. A magnet link shows “Connecting” until a peer sends its file list.',
    ],
  },
  {
    heading: 'Watch in the browser',
    items: [
      'Press Play on a torrent to watch its main video while it downloads. You can seek ahead; that part downloads first.',
      'Press the torrent’s name to see its files. Each video has its own Play, and only the videos you play are downloaded, plus the next episode once the one playing is downloaded.',
      'When an episode ends, the next one starts after a 10-second countdown. Press Play now to start it straight away, or Cancel to stay.',
      'Subtitles with the same name as the video are in the player’s captions menu.',
      'MKV, AVI and some other files may not play in a browser. If the player says so, watch them in VLC instead.',
      'Back returns to the list. The player’s address opens the same video on another device.',
    ],
  },
  {
    heading: 'What the list shows',
    items: [
      'Connecting: looking for peers or checking files already on disk.',
      'Downloading, with progress, speed and number of peers.',
      'Seeding: finished. It keeps sharing while it is in the list.',
      'No peers yet, still searching: nobody has the torrent right now. It keeps looking.',
      'Paused: stopped by you, or because the disk limit was reached.',
      'Failed: the reason is shown. Retry adds it again.',
    ],
  },
  {
    heading: 'Pause and remove',
    items: [
      'Pause stops a torrent downloading and sharing, and keeps what it has. Playing one of its videos resumes it.',
      'Remove deletes the torrent and its downloaded files, after asking.',
      'Torrents are kept when the server restarts, and carry on downloading.',
    ],
  },
  {
    heading: 'Watch on the TV with VLC',
    items: [
      'In VLC on the TV, open Browse, then Local network, then “stream on” and the computer’s name. Each torrent is a folder of its videos, with a folder per season when it holds more than one.',
      'If it isn’t listed, open Settings: Watch on TV shows a playlist address. In VLC choose Stream (or Network Stream), enter it and save it as a favourite.',
      'VLC plays formats browsers often can’t, such as MKV. The TV must be on the same network as the computer.',
      'On a Roku, open Roku Media Player and pick “stream on” and the computer’s name. Videos it probably can’t play, such as HEVC (x265), say “may not play” after the title, and “Not for Roku” in the file list here.',
    ],
  },
  {
    heading: 'Your own videos',
    items: [
      'If the server was started with a media folder (MEDIA_DIR), its videos are listed under Media folder, below the torrents, each with Play.',
      'They are on the TV too: in the playlist, and as a Media folder in VLC’s Local network list.',
      'New files show up within a minute. The folder is only read: nothing in it is ever changed or deleted.',
    ],
  },
  {
    heading: 'Settings',
    items: [
      'Settings, in the header, has the TV address, the switch for VLC’s Local network, and a disk limit. At the limit, downloads pause until you free space or raise it.',
      'Leftover files that no torrent owns are listed there too, each with a Delete button.',
    ],
  },
  {
    heading: 'Other devices',
    items: [
      'Open this page’s address on any phone, tablet or computer on the same network. They all see the same list.',
      'On a Mac, iPhone or recent Android phone, http://stream.local:1234 opens it too, and the computer’s terminal shows a QR code to scan.',
      'If a phone says it can’t connect, check it is on the same Wi-Fi. On Android, also allow the browser to find nearby devices (Settings > Apps > the browser > Permissions > Nearby devices).',
    ],
  },
];

// Where the guide remembers that it has opened once on this device.
export const HELP_SEEN_KEY = 'stream.helpSeen';

type SeenStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface HelpGuide {
  // The Help button for the header: it opens the guide, or closes it.
  button: HTMLButtonElement;
  dialog: HTMLDialogElement;
  open(): void;
  close(): void;
  toggle(): void;
  // Opens the guide on a device's first visit, and remembers that it did.
  openOnFirstVisit(storage: SeenStorage | null): void;
}

export function helpGuide(parent: HTMLElement): HelpGuide {
  const titleId = uniqueId('help-title');
  const closeButton = button({ label: 'Close', onClick: () => close() });
  const content = el(
    'div',
    { className: 'help-guide__content' },
    // Close is at the top, so focusing it doesn't scroll to the end.
    el(
      'div',
      { className: 'help-guide__header' },
      el('h2', { text: 'How to use stream', attrs: { id: titleId } }),
      closeButton,
    ),
    ...HELP_SECTIONS.map(({ heading, items }) =>
      el(
        'section',
        { className: 'help-guide__section' },
        el('h3', { text: heading }),
        el('ul', {}, ...items.map((text) => el('li', { text }))),
      ),
    ),
    el(
      'p',
      { className: 'help-guide__hint' },
      'Press ? to open or close this guide.',
    ),
  );
  const dialog = el(
    'dialog',
    { className: 'help-guide', attrs: { 'aria-labelledby': titleId } },
    content,
  );
  const helpButton = button({ label: 'Help', onClick: () => toggle() });
  helpButton.setAttribute('aria-haspopup', 'dialog');
  helpButton.setAttribute('aria-expanded', 'false');

  function open(): void {
    if (dialog.open) return;
    if (!dialog.isConnected) parent.append(dialog);
    dialog.showModal();
    helpButton.setAttribute('aria-expanded', 'true');
    closeButton.focus();
  }

  function close(): void {
    if (dialog.open) dialog.close();
  }

  function toggle(): void {
    if (dialog.open) close();
    else open();
  }

  // Escape closes the dialog without going through close().
  dialog.addEventListener('close', () => {
    helpButton.setAttribute('aria-expanded', 'false');
  });
  // The content fills the dialog, so a click on the dialog itself is a
  // click on the backdrop around it.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });

  return {
    button: helpButton,
    dialog,
    open,
    close,
    toggle,
    openOnFirstVisit(storage) {
      try {
        if (!storage || storage.getItem(HELP_SEEN_KEY)) return;
        storage.setItem(HELP_SEEN_KEY, '1');
      } catch {
        // Storage can be blocked (private windows); then never open it.
        return;
      }
      open();
    },
  };
}

// "?" opens or closes the guide, except while typing in a field.
export function isHelpShortcut(event: KeyboardEvent): boolean {
  if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }
  const target = event.target;
  if (!(target instanceof HTMLElement)) return true;
  return !(
    target.isContentEditable ||
    target.closest('input, textarea, select') !== null
  );
}
