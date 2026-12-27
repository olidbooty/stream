import { describe, expect, it } from 'vitest';
import type { Torrent, TorrentFile } from 'webtorrent';
import { FakeTorrent } from '../test/mocks/webtorrent.js';
import { filePieces, MAX_SEGMENTS } from './file-pieces.js';

const PIECE = 16 * 1024;

function torrentWith(lengths: number[]) {
  const torrent = new FakeTorrent('magnet:?xt=urn:btih:fixture');
  torrent.simulateMetadata({
    files: lengths.map((length, i) => ({ name: `${i}.mp4`, length })),
  });
  const pieces = (index: number) =>
    filePieces(
      torrent as unknown as Torrent,
      torrent.files[index] as unknown as TorrentFile,
    );
  return { torrent, pieces };
}

describe('filePieces', () => {
  it('gives one segment per piece for a small file', () => {
    const { torrent, pieces } = torrentWith([4 * PIECE]);
    torrent.simulatePieces([0, 2]);

    expect(pieces(0)).toEqual({
      length: 4 * PIECE,
      done: false,
      segments: [1, 0, 1, 0],
    });
  });

  it('groups a large file into at most 200 segments', () => {
    const { torrent, pieces } = torrentWith([1000 * PIECE]);
    // The first half of the first segment's five pieces, and all of the last's.
    torrent.simulatePieces([0, 1, 995, 996, 997, 998, 999]);

    const { segments } = pieces(0);
    expect(segments).toHaveLength(MAX_SEGMENTS);
    expect(segments[0]).toBe(0.4);
    expect(segments[1]).toBe(0);
    expect(segments[MAX_SEGMENTS - 1]).toBe(1);
  });

  it("counts only the pieces of the file's own bytes", () => {
    // File 1 starts half way into piece 1 and ends half way into piece 3.
    const { torrent, pieces } = torrentWith([1.5 * PIECE, 2 * PIECE]);
    torrent.simulatePieces([0, 3]);

    expect(pieces(1).segments).toEqual([0, 0, 1]);
  });

  it('reports a finished file as whole', () => {
    const { torrent, pieces } = torrentWith([3 * PIECE]);
    torrent.simulateDone();

    expect(pieces(0)).toEqual({
      length: 3 * PIECE,
      done: true,
      segments: [1, 1, 1],
    });
  });

  it('has no segments for an empty file', () => {
    const { pieces } = torrentWith([0]);

    expect(pieces(0)).toEqual({ length: 0, done: true, segments: [] });
  });
});
