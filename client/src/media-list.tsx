import { render } from 'preact';
import type { MediaFolderInfo, MediaVideo } from '../../server/media-folder.js';
import type { Api } from './api.js';
import { formatBytes } from './format.js';
import { mediaPlayHref } from './player-route.js';
import { LinkButton } from './ui/button.js';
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

function Tags({ video }: { video: MediaVideo }) {
  return (
    <>
      {video.media === 'video-may-not-play' && (
        <span class="file-list__tag file-list__tag--warning">May not play</span>
      )}
      {video.roku.length > 0 && (
        <span class="file-list__tag file-list__tag--warning">
          {`Not for Roku (${video.roku.join(', ')})`}
        </span>
      )}
      {video.subtitles.length > 0 && (
        <span class="file-list__tag">Subtitles</span>
      )}
      {video.sample && <span class="file-list__tag">Sample</span>}
    </>
  );
}

function MediaVideos({ videos }: { videos: MediaVideo[] }) {
  return (
    <>
      <h2 id="media-heading">Media folder</h2>
      <p class="torrent-list__empty" hidden={videos.length > 0}>
        No videos in your media folder yet. Copy some in and they show up here
        within a minute.
      </p>
      <ul class="file-list">
        {videos.map((video) => (
          <li class="file-list__item" key={video.id} data-id={video.id}>
            <span class="file-list__path" title={video.title}>
              {video.path}
            </span>
            <span class="file-list__size">{formatBytes(video.length)}</span>
            <Tags video={video} />
            <LinkButton href={mediaPlayHref(video.id)}>Play</LinkButton>
          </li>
        ))}
      </ul>
    </>
  );
}

export function mediaList({
  api,
}: {
  api: Pick<Api, 'getMediaFolder'>;
}): MediaList {
  const element = el('section', {
    className: 'media-list',
    attrs: { 'aria-labelledby': 'media-heading' },
  });
  element.hidden = true;

  function show({ on, videos }: MediaFolderInfo): void {
    element.hidden = !on;
    render(<MediaVideos videos={videos} />, element);
  }
  show({ on: false, videos: [] });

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
