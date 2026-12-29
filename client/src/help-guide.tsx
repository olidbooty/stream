import { createPortal } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Button } from './ui/button.js';
import { useUniqueId } from './ui/dom.js';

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
      'Within seconds it says what is inside: picture size and running time. Press … (or the name) for its sound and subtitle languages and its files. A warning (⚠) means something is certainly wrong, such as a program pretending to be a video. Never open those.',
    ],
  },
  {
    heading: 'Find a torrent with Search',
    items: [
      'Search, in the header, looks on the torrent sites ticked in Settings and in the Internet Archive at once, and lists what they find together.',
      'Type a film or show and pick Any, Film or TV. For TV you can add a season and an episode.',
      'Results are grouped by film or show, with its poster and name. Underneath are its versions, best seeded first, each with its full name, size, seeds, age and the site it came from. Press … for more, such as why a Roku may not play it. A greyed version has no seeders, so it probably won’t download.',
      'Shows get posters from TVmaze. Films need a free TMDB key, saved under Posters in Settings; until then they show their first letter.',
      'Add starts it and takes you back to the list. One you already have says “In your list”.',
      'Internet Archive results say “Web seeded”: they download from the Archive’s own servers, so they need no seeders.',
      'If Search says it is off, press Settings to turn it on.',
    ],
  },
  {
    heading: 'Watch in the browser',
    items: [
      'Press Play on a torrent to watch its main video while it downloads. You can seek ahead; that part downloads first.',
      'The seek bar shows what is already downloaded in light grey, so you can see where you can jump to without waiting.',
      'Press the torrent’s name or … to see its files. Each video has its own Play, and only the videos you play are downloaded, plus the next episode once the one playing is downloaded.',
      'When an episode ends, the next one starts after a 10-second countdown. Press Play now to start it straight away, or Cancel to stay.',
      'Subtitles with the same name as the video are in the player’s subtitles menu; the next episode keeps the language you picked. The speed menu plays from half to double speed.',
      'Keys while a video plays: Space or K to pause, the arrows to skip 5 s or change the volume, J and L to skip 10 s, M to mute, F for full screen, C for subtitles, and > or < for speed.',
      '“Use the browser’s controls” under the video swaps these controls for your browser’s own.',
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
      'Settings, in the header, starts with Search: turn on “Search torrent sites” and stream downloads Prowlarr, the program that searches them (about 100 MB, once, about a minute). Then press Choose sites and tick the sites to search; each is tested as you tick it, and one behind Cloudflare says “Not supported”. Settings lists the ones you ticked.',
      'The Internet Archive has its own switch there and works without Prowlarr. Remove Prowlarr turns search off and deletes it and the sites you ticked.',
      'Posters, under Search, turns the search posters on or off and takes your TMDB key for film posters. To find a poster, stream sends the film or show’s name and year to TVmaze or TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.',
      'Settings also has the TV address, the switch for VLC’s Local network, and a disk limit. At the limit, downloads pause until you free space or raise it.',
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

export type SeenStorage = Pick<Storage, 'getItem' | 'setItem'>;

// Whether this is the device's first visit, remembered as it is asked.
function firstVisit(storage: SeenStorage | null): boolean {
  try {
    if (!storage || storage.getItem(HELP_SEEN_KEY)) return false;
    storage.setItem(HELP_SEEN_KEY, '1');
    return true;
  } catch {
    // Storage can be blocked (private windows); then never open it.
    return false;
  }
}

export interface HelpGuideProps {
  // Where the first visit is remembered; with none, the guide never opens
  // by itself.
  storage?: SeenStorage | null;
  // Where the dialog goes: the page's <body>.
  parent?: HTMLElement;
}

// The Help button for the header, which opens the guide or closes it, and
// the guide's dialog. "?" does the same, and a device's first visit opens it.
export function HelpGuide({
  storage = null,
  parent = document.body,
}: HelpGuideProps) {
  const titleId = useUniqueId('help-title');
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  function show(): void {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    setOpen(true);
    closeButton.current?.focus();
  }

  function close(): void {
    if (dialog.current?.open) dialog.current.close();
  }

  function toggle(): void {
    if (dialog.current?.open) close();
    else show();
  }

  // Once, as the page starts.
  useLayoutEffect(() => {
    if (firstVisit(storage)) show();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isHelpShortcut(event)) {
        event.preventDefault();
        toggle();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <Button aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
        Help
      </Button>
      {createPortal(
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop; Escape closes it from the keyboard.
        <dialog
          ref={dialog}
          class="help-guide"
          aria-labelledby={titleId}
          // Escape closes the dialog without going through close().
          onClose={() => setOpen(false)}
          // The content fills the dialog, so a click on the dialog itself
          // is a click on the backdrop around it.
          onClick={(event) => {
            if (event.target === dialog.current) close();
          }}
        >
          <div class="help-guide__content">
            {/* Close is at the top, so focusing it doesn't scroll to the end. */}
            <div class="help-guide__header">
              <h2 id={titleId}>How to use stream</h2>
              <Button ref={closeButton} onClick={close}>
                Close
              </Button>
            </div>
            {HELP_SECTIONS.map(({ heading, items }) => (
              <section class="help-guide__section" key={heading}>
                <h3>{heading}</h3>
                <ul>
                  {items.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              </section>
            ))}
            <p class="help-guide__hint">Press ? to open or close this guide.</p>
          </div>
        </dialog>,
        parent,
      )}
    </>
  );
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
