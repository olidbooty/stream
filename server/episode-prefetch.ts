import type { Torrent } from 'webtorrent';
import { nextEpisode } from './media.js';
import { mediaInputs, type TorrentSelection } from './torrent-selection.js';

// Step 3.13: while an episode plays, the next one downloads, so it starts
// without a wait in VLC or on the TV. It waits until the playing episode is
// on disk, so the two never share the bandwidth the playing one needs, and it
// only ever goes one episode ahead: the one after that starts when the next
// one is played. Selecting it is the same as pressing Play on it (Decision
// #18), so it is saved and survives a restart like any selection.
export class EpisodePrefetch {
  // The episode playing in each torrent and the listener waiting for it to
  // finish. Weak, so a removed torrent leaves nothing behind.
  private readonly waiting = new WeakMap<
    Torrent,
    { index: number; check: () => void }
  >();

  constructor(private readonly selection: TorrentSelection) {}

  // A video of `torrent` is being streamed. Idempotent, so every Range
  // request of a seek can call it.
  playing(torrent: Torrent, index: number): void {
    const current = this.waiting.get(torrent);
    if (current?.index === index) return;
    if (current) this.stop(torrent, current.check);

    const next = nextEpisode(mediaInputs(torrent), index);
    if (next === null) return;
    const check = () => {
      if (!torrent.files[index]?.done) return;
      this.stop(torrent, check);
      this.selection.selectVideo(torrent, next);
    };
    this.waiting.set(torrent, { index, check });
    torrent.on('download', check);
    // Already on disk: there may be nothing left to download, so no event.
    check();
  }

  private stop(torrent: Torrent, check: () => void): void {
    torrent.off('download', check);
    this.waiting.delete(torrent);
  }
}
