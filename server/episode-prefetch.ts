import type { Torrent } from 'webtorrent';
import { nextEpisode } from './media.js';
import { mediaInputs, type TorrentSelection } from './torrent-selection.js';

// Step 3.13: while an episode plays, the next one downloads, so it starts
// without a wait in VLC or on the TV. It waits until the playing episode is
// on disk, so the two never share the bandwidth the playing one needs, and it
// only ever goes one episode ahead: the one after that starts when the next
// one is played. It is skipped when the rest of the next episode would take
// the download folder past the disk limit (4.3). Selecting it is the same as pressing Play on it (Decision
// #18), so it is saved and survives a restart like any selection.
export class EpisodePrefetch {
  // The streamed episodes of each torrent still waiting to be on disk. A set
  // per torrent rather than one episode, so a player that probes another file
  // while one plays doesn't make it forget the one playing. Weak, so a
  // removed torrent leaves nothing behind.
  private readonly waiting = new WeakMap<Torrent, Set<number>>();

  // fits says whether this many more bytes stay within the disk limit.
  constructor(
    private readonly selection: TorrentSelection,
    private readonly fits: (bytes: number) => boolean = () => true,
  ) {}

  // A video of `torrent` is being streamed. Idempotent, so every Range
  // request of a seek can call it.
  playing(torrent: Torrent, index: number): void {
    let waiting = this.waiting.get(torrent);
    if (waiting?.has(index)) return;
    const next = nextEpisode(mediaInputs(torrent), index);
    if (next === null) return;
    if (!waiting) {
      waiting = new Set();
      this.waiting.set(torrent, waiting);
    }
    const episodes = waiting;
    const check = () => {
      if (!torrent.files[index]?.done) return;
      torrent.off('download', check);
      episodes.delete(index);
      const file = torrent.files[next];
      if (file && this.fits(file.length - file.downloaded)) {
        this.selection.selectVideo(torrent, next);
      }
    };
    episodes.add(index);
    torrent.on('download', check);
    // Already on disk: there may be nothing left to download, so no event.
    check();
  }
}
