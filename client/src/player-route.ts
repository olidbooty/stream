// The player has its own address on the page, #play/<infoHash>/<index>
// (#play/media/<id> for a video of the media folder, step 5.3), so
// the browser's Back button closes it and a link to a film can be opened on
// another device. No router library: the page has four views, the list, the
// player, the settings page at #settings and the search page at #search.

export type PlayRoute = TorrentPlayRoute | MediaPlayRoute;

export interface TorrentPlayRoute {
  infoHash: string;
  index: number;
}

export interface MediaPlayRoute {
  mediaId: string;
}

const PLAY = /^#play\/([0-9a-f]{40})\/(0|[1-9][0-9]{0,8})$/i;
const PLAY_MEDIA = /^#play\/media\/([0-9a-f]{16})$/i;

export function parsePlayRoute(hash: string): PlayRoute | null {
  const media = PLAY_MEDIA.exec(hash);
  if (media) return { mediaId: media[1].toLowerCase() };
  const match = PLAY.exec(hash);
  if (!match) return null;
  return { infoHash: match[1].toLowerCase(), index: Number(match[2]) };
}

export function mediaPlayHref(id: string): string {
  return `#play/media/${id}`;
}

export function playHref(infoHash: string, index: number): string {
  return `#play/${infoHash}/${index}`;
}

export const SETTINGS_HREF = '#settings';

export function isSettingsRoute(hash: string): boolean {
  return hash === SETTINGS_HREF;
}

// Step 6.3: the search page.
export const SEARCH_HREF = '#search';

export function isSearchRoute(hash: string): boolean {
  return hash === SEARCH_HREF;
}
