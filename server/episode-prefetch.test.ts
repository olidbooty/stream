import { describe, expect, it } from 'vitest';
import type { Torrent } from 'webtorrent';
import { FakeWebTorrent } from '../test/mocks/webtorrent.js';
import { EpisodePrefetch } from './episode-prefetch.js';
import { TorrentSelection } from './torrent-selection.js';

const SEASON = [
  { name: 'Episode 1.mp4', path: 'Show/Episode 1.mp4', length: 1000 },
  { name: 'Episode 2.mp4', path: 'Show/Episode 2.mp4', length: 1000 },
  { name: 'Episode 2.en.srt', path: 'Show/Episode 2.en.srt', length: 10 },
  { name: 'Episode 3.mp4', path: 'Show/Episode 3.mp4', length: 1000 },
  { name: 'Trailer.mp4', path: 'Show/Trailer.mp4', length: 50 },
];

function season(fits?: (bytes: number) => boolean) {
  const client = new FakeWebTorrent();
  const fake = client.add('magnet:?xt=urn:btih:' + 'a'.repeat(40), {
    deselect: true,
  });
  fake.simulateMetadata({ name: 'Show', files: SEASON });
  const torrent = fake as unknown as Torrent;
  const selection = new TorrentSelection();
  selection.watch(torrent);
  const prefetch = new EpisodePrefetch(selection, fits);
  const selected = () => [...(selection.get(torrent) ?? [])].sort();
  return { fake, torrent, prefetch, selected };
}

describe('EpisodePrefetch', () => {
  it('selects the next episode and its subtitles once the playing one is done', () => {
    const { fake, torrent, prefetch, selected } = season();

    prefetch.playing(torrent, 0);
    fake.simulateFileDownload(0, 999);
    expect(selected()).toEqual([0]);

    fake.simulateFileDownload(0, 1);
    expect(selected()).toEqual([0, 1, 2]);
  });

  it('selects at once when the playing episode is already on disk', () => {
    const { fake, torrent, prefetch, selected } = season();
    fake.simulateFileDownload(0, 1000);

    prefetch.playing(torrent, 0);
    expect(selected()).toEqual([0, 1, 2]);
  });

  it('goes only one episode ahead', () => {
    const { fake, torrent, prefetch, selected } = season();
    prefetch.playing(torrent, 0);
    fake.simulateFileDownload(0, 1000);
    fake.simulateFileDownload(1, 1000);
    expect(selected()).toEqual([0, 1, 2]);

    prefetch.playing(torrent, 1);
    expect(selected()).toEqual([0, 1, 2, 3]);
  });

  it('keeps waiting for an episode while another file is probed', () => {
    const { fake, torrent, prefetch, selected } = season();
    prefetch.playing(torrent, 0);
    prefetch.playing(torrent, 1);

    fake.simulateFileDownload(0, 1000);
    expect(selected()).toEqual([0, 1, 2]);
    fake.simulateFileDownload(1, 1000);
    expect(selected()).toEqual([0, 1, 2, 3]);
  });

  it('fetches nothing after the last episode or an extra', () => {
    const { fake, torrent, prefetch, selected } = season();
    fake.simulateFileDownload(3, 1000);
    fake.simulateFileDownload(4, 50);

    prefetch.playing(torrent, 3);
    prefetch.playing(torrent, 4);
    expect(selected()).toEqual([0]);
  });

  it('skips the next episode when it would pass the disk limit', () => {
    const asked: number[] = [];
    const { fake, torrent, prefetch, selected } = season((bytes) => {
      asked.push(bytes);
      return false;
    });
    fake.simulateFileDownload(1, 400);

    prefetch.playing(torrent, 0);
    fake.simulateFileDownload(0, 1000);
    expect(asked).toEqual([600]);
    expect(selected()).toEqual([0]);
  });
});
