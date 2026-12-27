import type { MediaFolderInfo, MediaVideo } from '../../server/media-folder.js';
import type { Api } from './api.js';
import { formatBytes } from './format.js';
import { mediaPlayHref } from './player-route.js';
import { linkButton } from './ui/button.js';
import { el } from './ui/dom.js';

// Step 5.3: the videos in the server's media folder (MEDIA_DIR), under the
// torrents, each with Play. Hidden when the server has no media folder.

export interface MediaList {
  element: HTMLElement;
  // Fetches the list again; the server rescans at most every 30 seconds.
  load(): Promise<void>;
  // Shows a list already fetched, e.g. in the gallery.
  show(info: MediaFolderInfo): void;
}

function tags(video: MediaVideo): HTMLElement[] {
  const result: HTMLElement[] = [];
  if (video.media === 'video-may-not-play') {
    result.push(
      el('span', {
        className: 'file-list__tag file-list__tag--warning',
        text: 'May not play',
      }),
    );
  }
  if (video.roku.length > 0) {
    result.push(
      el('span', {
        className: 'file-list__tag file-list__tag--warning',
        text: `Not for Roku (${video.roku.join(', ')})`,
      }),
    );
  }
  if (video.subtitles.length > 0) {
    result.push(el('span', { className: 'file-list__tag', text: 'Subtitles' }));
  }
  if (video.sample) {
    result.push(el('span', { className: 'file-list__tag', text: 'Sample' }));
  }
  return result;
}

export function mediaList({
  api,
}: {
  api: Pick<Api, 'getMediaFolder'>;
}): MediaList {
  const items = el('ul', { className: 'file-list' });
  const empty = el('p', {
    className: 'torrent-list__empty',
    text: 'No videos in your media folder yet. Copy some in and they show up here within a minute.',
  });
  const element = el(
    'section',
    {
      className: 'media-list',
      attrs: { 'aria-labelledby': 'media-heading' },
    },
    el('h2', { text: 'Media folder', attrs: { id: 'media-heading' } }),
    empty,
    items,
  );
  element.hidden = true;

  function show({ on, videos }: MediaFolderInfo): void {
    element.hidden = !on;
    empty.hidden = videos.length > 0;
    items.replaceChildren(
      ...videos.map((video) =>
        el(
          'li',
          { className: 'file-list__item', attrs: { 'data-id': video.id } },
          el('span', {
            className: 'file-list__path',
            text: video.path,
            attrs: { title: video.title },
          }),
          el('span', {
            className: 'file-list__size',
            text: formatBytes(video.length),
          }),
          ...tags(video),
          linkButton({ label: 'Play', href: mediaPlayHref(video.id) }),
        ),
      ),
    );
  }

  return {
    element,
    show,
    async load() {
      try {
        show(await api.getMediaFolder());
      } catch {
        // An older server, or it is down: the list stays as it was.
      }
    },
  };
}
