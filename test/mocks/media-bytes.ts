// Builds small MKV and MP4 headers byte by byte, for tests of
// server/media-header.ts that must run without ffmpeg (step 4.6).

// ---------------------------------------------------------------- Matroska

function idBytes(id: number): number[] {
  const bytes: number[] = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return bytes;
}

// Sizes always as 8 bytes, which every reader must handle.
function sizeBytes(size: number): number[] {
  const bytes = [0x01];
  for (let shift = 6; shift >= 0; shift--) {
    bytes.push(Math.floor(size / 256 ** shift) % 256);
  }
  return bytes;
}

export type Ebml = Uint8Array;

export function el(id: number, ...content: (Ebml | number[])[]): Ebml {
  const body = content.flatMap((part) => [...part]);
  return Uint8Array.from([...idBytes(id), ...sizeBytes(body.length), ...body]);
}

export function uintEl(id: number, value: number): Ebml {
  const bytes: number[] = [];
  for (
    let rest = value;
    rest > 0 || bytes.length === 0;
    rest = Math.floor(rest / 256)
  ) {
    bytes.unshift(rest % 256);
  }
  return el(id, bytes);
}

export function stringEl(id: number, value: string): Ebml {
  return el(id, [...new TextEncoder().encode(value)]);
}

export function floatEl(id: number, value: number): Ebml {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return el(id, [...bytes]);
}

export const MKV = {
  EBML: 0x1a45dfa3,
  DOC_TYPE: 0x4282,
  SEGMENT: 0x18538067,
  SEEK_HEAD: 0x114d9b74,
  SEEK: 0x4dbb,
  SEEK_ID: 0x53ab,
  SEEK_POSITION: 0x53ac,
  INFO: 0x1549a966,
  TIMESTAMP_SCALE: 0x2ad7b1,
  DURATION: 0x4489,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  TRACK_NUMBER: 0xd7,
  TRACK_TYPE: 0x83,
  CODEC_ID: 0x86,
  CODEC_PRIVATE: 0x63a2,
  NAME: 0x536e,
  LANGUAGE: 0x22b59c,
  FLAG_DEFAULT: 0x88,
  FLAG_FORCED: 0x55aa,
  VIDEO: 0xe0,
  PIXEL_WIDTH: 0xb0,
  PIXEL_HEIGHT: 0xba,
  AUDIO: 0xe1,
  CHANNELS: 0x9f,
  CLUSTER: 0x1f43b675,
};

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// An MKV: EBML header, then a Segment of the given children.
export function mkv(...segment: Ebml[]): Uint8Array {
  return concat(
    el(MKV.EBML, stringEl(MKV.DOC_TYPE, 'matroska')),
    el(MKV.SEGMENT, ...segment),
  );
}

// --------------------------------------------------------------------- MP4

export function box(type: string, ...content: (Uint8Array | number[])[]) {
  const body = content.flatMap((part) => [...part]);
  const size = body.length + 8;
  return Uint8Array.from([
    (size >>> 24) & 0xff,
    (size >>> 16) & 0xff,
    (size >>> 8) & 0xff,
    size & 0xff,
    ...[...type].map((char) => char.charCodeAt(0)),
    ...body,
  ]);
}

export const u16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];
export const u32 = (value: number) => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];
const zeros = (count: number) => new Array<number>(count).fill(0);

function packedLanguage(code: string): number[] {
  const [a, b, c] = [...code].map((char) => char.charCodeAt(0) - 0x60);
  return u16((a << 10) | (b << 5) | c);
}

export interface Mp4Track {
  handler: 'vide' | 'soun' | 'sbtl';
  entry: string;
  language?: string;
  width?: number;
  height?: number;
  channels?: number;
  // An avcC or hvcC record for video, an esds object type for mp4a.
  config?: { type: 'avcC' | 'hvcC'; bytes: number[] };
  objectType?: number;
  enabled?: boolean;
}

function sampleEntry(track: Mp4Track): Uint8Array {
  if (track.handler === 'vide') {
    return box(
      track.entry,
      zeros(6),
      u16(1),
      zeros(16),
      u16(track.width ?? 0),
      u16(track.height ?? 0),
      zeros(50),
      ...(track.config ? [box(track.config.type, track.config.bytes)] : []),
    );
  }
  if (track.handler === 'soun') {
    return box(
      track.entry,
      zeros(6),
      u16(1),
      zeros(8),
      u16(track.channels ?? 2),
      u16(16),
      zeros(4),
      u32(48000 << 16),
      ...(track.objectType !== undefined
        ? [
            box('esds', zeros(4), [
              0x03,
              0x80,
              0x80,
              0x80,
              20,
              ...u16(1),
              0,
              0x04,
              0x80,
              0x80,
              0x80,
              13,
              track.objectType,
              ...zeros(12),
            ]),
          ]
        : []),
    );
  }
  return box(track.entry, zeros(6), u16(1), zeros(30));
}

function trak(track: Mp4Track): Uint8Array {
  return box(
    'trak',
    box('tkhd', [0, 0, 0, track.enabled === false ? 0 : 1], zeros(80)),
    box(
      'mdia',
      box(
        'mdhd',
        zeros(4),
        zeros(8),
        u32(1000),
        u32(1000),
        packedLanguage(track.language ?? 'und'),
        zeros(2),
      ),
      box(
        'hdlr',
        zeros(8),
        [...track.handler].map((char) => char.charCodeAt(0)),
        zeros(13),
      ),
      box(
        'minf',
        box('stbl', box('stsd', zeros(4), u32(1), sampleEntry(track))),
      ),
    ),
  );
}

export function moov(seconds: number, tracks: Mp4Track[]): Uint8Array {
  return box(
    'moov',
    box('mvhd', zeros(4), zeros(8), u32(600), u32(seconds * 600), zeros(80)),
    ...tracks.map(trak),
  );
}

// An MP4 with its index after `mdatBytes` of media, as many encoders write.
export function mp4MoovAtEnd(
  mdatBytes: number,
  seconds: number,
  tracks: Mp4Track[],
): Uint8Array {
  return concat(
    box(
      'ftyp',
      [...'isom'].map((c) => c.charCodeAt(0)),
      u32(512),
    ),
    box('mdat', zeros(mdatBytes)),
    moov(seconds, tracks),
  );
}
