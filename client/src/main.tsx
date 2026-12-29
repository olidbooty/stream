import './styles/tokens.css';
import './styles/components.css';
import { render } from 'preact';
import { createApi } from './api.js';
import { HelpGuide } from './help-guide.js';
import { STATUS_MESSAGES, startLiveUpdates } from './live-updates.js';
import { mediaList } from './media-list.js';
import { createPlayer } from './player.js';
import {
  isSearchRoute,
  isSettingsRoute,
  parsePlayRoute,
  SEARCH_HREF,
  SETTINGS_HREF,
} from './player-route.js';
import { posterSettings } from './poster-settings.js';
import { searchPage } from './search-page.js';
import { searchSettings } from './search-settings.js';
import { diskFullMessage, settingsPanel } from './settings-panel.js';
import { torrentForm } from './torrent-form.js';
import { torrentList } from './torrent-list.js';
import { tvPlaylist } from './tv-playlist.js';
import { LinkButton } from './ui/button.js';
import { confirmDialog } from './ui/confirm-dialog.js';
import { el } from './ui/dom.js';
import { StatusBanner } from './ui/status-banner.js';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('index.html is missing the #app element');

const api = createApi();

// Pulls the list once after an add or remove, so it changes straight away
// instead of on the next event.
async function refresh(): Promise<void> {
  try {
    list.update(await api.listTorrents());
  } catch {
    // The event stream will bring the list when the server is back.
  }
}

const list = torrentList({
  api,
  confirm: (message) =>
    confirmDialog(document.body, { message, confirmLabel: 'Remove' }),
  onChanged: () => void refresh(),
});

// Step 5.3: the server's own media folder, under the torrents.
const media = mediaList({ api });
const player = createPlayer({ api, storage: storageOrNull() });
const form = torrentForm({ api, onAdded: () => void refresh() });
const tv = tvPlaylist({ api, clipboard: navigator.clipboard });
// Step 6.3: an added result shows in the list straight away, where 4.6
// tells what is inside it.
const search = searchPage({
  api,
  onAdded: () => {
    void refresh();
    location.hash = '';
  },
});
const settings = settingsPanel({
  api,
  confirm: (message) =>
    confirmDialog(document.body, { message, confirmLabel: 'Delete' }),
});

// Step 6.4: search on or off and the sites it asks, first on the settings
// page, since the Search page sends people there while search is off.
const searchSetup = searchSettings({
  api,
  confirm: (message) =>
    confirmDialog(document.body, { message, confirmLabel: 'Remove' }),
});

// Step 6.9: posters for search results and the TMDB key, under Search.
const posterSetup = posterSettings({ api });

// The parts of the page main.ts draws itself: the header and the two
// banners over the list. A banner's slot takes no space of its own, so a
// hidden banner leaves no gap in the page's grid.
const header = el('header', { className: 'page-header' });
const banners = {
  // Live updates being down.
  status: el('div', { className: 'page-slot' }),
  // Decision #36: the list says when the disk limit holds downloads back.
  disk: el('div', { className: 'page-slot' }),
};
let listShown = true;
let statusMessage: string | null = null;
let diskMessage: string | null = null;

function draw(): void {
  render(
    <>
      <h1>stream</h1>
      <div class="page-header__actions">
        <LinkButton href={SEARCH_HREF} hidden={!listShown}>
          Search
        </LinkButton>
        <LinkButton href={SETTINGS_HREF} hidden={!listShown}>
          Settings
        </LinkButton>
        {/* Step 2.8: how to use the page, behind Help and "?". A new device
            gets the guide once. */}
        <HelpGuide storage={storageOrNull()} />
      </div>
    </>,
    header,
  );
  render(<StatusBanner message={statusMessage} />, banners.status);
  render(
    <StatusBanner message={listShown ? diskMessage : null} tone="warning" />,
    banners.disk,
  );
}

// Things set once and rarely changed: search, the TV address and the disk space.
const back = el('div');
render(<LinkButton href="#">Back to torrents</LinkButton>, back);
const settingsPage = el('div', { className: 'settings-page' });
settingsPage.append(
  back,
  searchSetup.element,
  posterSetup.element,
  tv.element,
  settings.element,
);
const searchBack = el('div');
render(<LinkButton href="#">Back to torrents</LinkButton>, searchBack);
const searchView = el('div', { className: 'search-page' });
searchView.append(searchBack, search.element);

app.replaceChildren(
  header,
  form,
  banners.status,
  banners.disk,
  list.element,
  media.element,
  settingsPage,
  searchView,
  player.element,
);
draw();

// Four views: the list, the player at #play/<infoHash>/<index>, the
// settings page at #settings or the search page at #search. The live list
// keeps running under the others; the player shows its stats.
function route(): void {
  const play = parsePlayRoute(location.hash);
  const settingsShown = !play && isSettingsRoute(location.hash);
  const searchShown = !play && isSearchRoute(location.hash);
  listShown = !play && !settingsShown && !searchShown;
  form.hidden = !listShown;
  list.element.hidden = !listShown;
  // Hidden too while the server has no media folder.
  if (!listShown) media.element.hidden = true;
  else {
    void media.load().then(() => {
      if (!listShown) media.element.hidden = true;
    });
  }
  draw();
  settingsPage.hidden = !settingsShown;
  searchView.hidden = !searchShown;
  search.setShown(searchShown);
  tv.setShown(settingsShown);
  settings.setShown(settingsShown);
  searchSetup.setShown(settingsShown);
  posterSetup.setShown(settingsShown);
  if (settingsShown) {
    void searchSetup.load();
    void posterSetup.load();
    void tv.load();
    void settings.load();
  }
  player.element.hidden = play === null;
  if (play) void player.open(play);
  else player.close();
}
window.addEventListener('hashchange', route);
route();

startLiveUpdates({
  createEventSource: (url) => new EventSource(url),
  document,
  onTorrents: (torrents) => {
    list.update(torrents);
    player.update(torrents);
    search.update(torrents);
    diskMessage = diskFullMessage(torrents);
    draw();
    // Usage changes as torrents download.
    settings.refresh();
  },
  onStatus: (status) => {
    statusMessage = status === 'live' ? null : STATUS_MESSAGES[status];
    draw();
    list.setStale(status !== 'live');
  },
});

// A tab opened in the background has no stream until it is shown.
void refresh();
app.dataset.ready = 'true';

function storageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
