import type {
  TorrentDetail,
  TorrentFileInfo,
} from '../../../server/torrents-api.js';
import { formatBytes } from '../format.js';
import { playHref } from '../player-route.js';
import { LinkButton } from './button.js';

// Set when only some files download (Decision #18); a torrent that downloads
// everything doesn't need every file marked.
type Download = 'Downloading' | 'Downloaded' | null;

function Tags({
  file,
  isMain,
  download,
}: {
  file: TorrentFileInfo;
  isMain: boolean;
  download: Download;
}) {
  return (
    <>
      {download && file.selected && (
        <span class="file-list__tag file-list__tag--download">{download}</span>
      )}
      {isMain && (
        <span class="file-list__tag file-list__tag--main">Main file</span>
      )}
      {file.media === 'video-may-not-play' ? (
        <span class="file-list__tag file-list__tag--warning">May not play</span>
      ) : (
        file.media === 'subtitle' && (
          <span class="file-list__tag">Subtitle</span>
        )
      )}
      {/* Step 4.2c: why a Roku probably can't play it, named so the owner
          knows before picking it on the TV. */}
      {file.roku.length > 0 && (
        <span class="file-list__tag file-list__tag--warning">
          {`Not for Roku (${file.roku.join(', ')})`}
        </span>
      )}
      {file.sample && <span class="file-list__tag">Sample</span>}
    </>
  );
}

// An episode leads with its show, season and episode (step 3.14), with the
// path under it; any other file shows its path.
function Name({ file }: { file: TorrentFileInfo }) {
  if (!file.episode) return <span class="file-list__path">{file.path}</span>;
  return (
    <span class="file-list__name">
      <span class="file-list__episode">{file.episode.title}</span>
      <span class="file-list__path file-list__path--under">{file.path}</span>
    </span>
  );
}

const isVideo = (file: TorrentFileInfo) =>
  file.media === 'video' || file.media === 'video-may-not-play';

// A torrent's files in torrent order, with the file the player will pick
// marked (3.1's mainFile), the files being downloaded marked when that isn't
// all of them, and videos the browser may refuse flagged.
export function FileList({
  detail,
}: {
  detail: Pick<TorrentDetail, 'infoHash' | 'files' | 'mainFile' | 'state'>;
}) {
  const files = detail.files ?? [];
  const download: Download = files.every((file) => file.selected)
    ? null
    : detail.state === 'seeding'
      ? 'Downloaded'
      : 'Downloading';
  return (
    <ul class="file-list">
      {files.map((file) => (
        <li class="file-list__item" key={file.index} data-index={file.index}>
          <Name file={file} />
          <span class="file-list__size">{formatBytes(file.length)}</span>
          <Tags
            file={file}
            isMain={file.index === detail.mainFile}
            download={download}
          />
          {/* Every video can be played, not just the main one (Decision #3). */}
          {detail.state !== 'error' && isVideo(file) && (
            <LinkButton href={playHref(detail.infoHash, file.index)}>
              Play
            </LinkButton>
          )}
        </li>
      ))}
    </ul>
  );
}
