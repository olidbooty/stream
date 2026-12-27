import type { Torrent, TorrentFile } from 'webtorrent';

// Step 3.8: which parts of a file are on disk, for the seek bar's pieces map
// (3.9). A 4 GB film with 256 KiB pieces has 16,000 pieces, far more than a
// seek bar has pixels, so the file's pieces are grouped into at most this
// many equal segments.
export const MAX_SEGMENTS = 200;

export interface FilePieces {
  // The file's size in bytes, so a client can map a segment to a time.
  length: number;
  // Every byte of the file is on disk.
  done: boolean;
  // Left to right across the file: the share of each segment's pieces that
  // are verified on disk, 0 to 1, to two decimal places. Empty for an empty
  // file.
  segments: number[];
}

// webtorrent@3 keeps the verified pieces in torrent.bitfield from the time
// the metadata is in, marking pieces already on disk as it checks them;
// @types/webtorrent doesn't declare it.
interface BitField {
  get(index: number): boolean;
}

export function filePieces(torrent: Torrent, file: TorrentFile): FilePieces {
  const { length } = file;
  if (length === 0) return { length, done: true, segments: [] };

  // The pieces the file's bytes fall in. A piece at either end can hold
  // bytes of the files next to it; it counts like any other.
  const { pieceLength } = torrent;
  const first = Math.floor(file.offset / pieceLength);
  const last = Math.floor((file.offset + length - 1) / pieceLength);
  const count = last - first + 1;
  const size = Math.min(MAX_SEGMENTS, count);

  if (file.done) return { length, done: true, segments: Array(size).fill(1) };

  const { bitfield } = torrent as Torrent & { bitfield?: BitField | null };
  const segments: number[] = [];
  for (let segment = 0; segment < size; segment++) {
    const start = first + Math.floor((segment * count) / size);
    const end = first + Math.floor(((segment + 1) * count) / size);
    let have = 0;
    if (bitfield) {
      for (let piece = start; piece < end; piece++) {
        if (bitfield.get(piece)) have++;
      }
    }
    segments.push(Math.round((have / (end - start)) * 100) / 100);
  }
  return { length, done: false, segments };
}
