import type { ProbedStream } from './roku.js';

// Step 4.6: reads a video's tracks from the start of the file, before the
// rest of it is downloaded, so the page can say what a torrent really holds
// seconds after it is added. Matroska (MKV, WebM) and MP4 (MOV, M4V) keep
// their track list in a header: MKV at the start, MP4 at the start or, for
// some files, the end. Other containers (AVI, TS) are left to ffprobe once the
// file is complete (step 4.2c's CodecProbe).
//
// The answer uses ffprobe's names and shapes (ProbedStream), so the Roku marks
// (server/roku.ts) read it the same way they read ffprobe, and the two can't
// describe one file in different words. server/media-header.test.ts checks
// that the two agree on real files made with ffmpeg.

// Reads `length` bytes from `start`, or fewer at the end of the file.
export type ByteReader = (start: number, length: number) => Promise<Uint8Array>;

export interface MediaHeader {
  container: 'matroska' | 'mp4';
  // Seconds; null when the header doesn't say.
  duration: number | null;
  streams: ProbedStream[];
}

// Reads are made in blocks of this size, and kept, so walking a header one
// small element at a time costs one read per block. A torrent piece is
// usually 256 KiB to 16 MiB, so the first block costs one piece.
const BLOCK_BYTES = 64 * 1024;

// The most of a header read before giving up: an MKV's Info or Tracks, or an
// MP4's whole index (moov), which for a two-hour film is a few megabytes.
const MAX_ELEMENT_BYTES = 32 * 1024 * 1024;

// The most elements or boxes looked at on the way to the header.
const MAX_STEPS = 256;

class Blocks {
  private readonly cache = new Map<number, Uint8Array>();

  constructor(
    private readonly read: ByteReader,
    readonly length: number,
  ) {}

  // Exactly `length` bytes from `start`, or fewer past the end of the file.
  async bytes(start: number, length: number): Promise<Uint8Array> {
    const end = Math.min(start + length, this.length);
    if (end <= start) return new Uint8Array(0);
    const first = Math.floor(start / BLOCK_BYTES);
    const last = Math.floor((end - 1) / BLOCK_BYTES);
    const out = new Uint8Array(end - start);
    for (let index = first; index <= last; index++) {
      let block = this.cache.get(index);
      if (!block) {
        block = await this.read(index * BLOCK_BYTES, BLOCK_BYTES);
        this.cache.set(index, block);
      }
      const blockStart = index * BLOCK_BYTES;
      const from = Math.max(start, blockStart) - blockStart;
      const to = Math.min(end, blockStart + block.length) - blockStart;
      if (to <= from) return out.subarray(0, blockStart + from - start);
      out.set(block.subarray(from, to), blockStart + from - start);
    }
    return out;
  }
}

const ascii = (bytes: Uint8Array) =>
  String.fromCharCode(...bytes).replace(/\0+$/, '');

const utf8 = (bytes: Uint8Array) =>
  new TextDecoder().decode(bytes).replace(/\0+$/, '');

function uint(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}

// The H.264 profile from an avcC box (MP4) or an MKV CodecPrivate, which
// hold the same record, named as ffprobe names it.
function h264Profile(config: Uint8Array | undefined): string | undefined {
  if (!config || config.length < 3) return undefined;
  const profile = config[1];
  const constraints = config[2];
  switch (profile) {
    case 66:
      return constraints & 0x40 ? 'Constrained Baseline' : 'Baseline';
    case 77:
      return 'Main';
    case 88:
      return 'Extended';
    case 100:
      return 'High';
    case 110:
      return constraints & 0x10 ? 'High 10 Intra' : 'High 10';
    case 122:
      return constraints & 0x10 ? 'High 4:2:2 Intra' : 'High 4:2:2';
    case 244:
      return 'High 4:4:4 Predictive';
    default:
      return undefined;
  }
}

// The HEVC profile from an hvcC record: "Main 10" is the 10-bit one.
function hevcProfile(config: Uint8Array | undefined): string | undefined {
  if (!config || config.length < 2) return undefined;
  return (
    { 1: 'Main', 2: 'Main 10', 3: 'Main Still Picture', 4: 'Rext' } as Record<
      number,
      string
    >
  )[config[1] & 0x1f];
}

function profileOf(
  codec: string,
  config: Uint8Array | undefined,
): string | undefined {
  if (codec === 'h264') return h264Profile(config);
  if (codec === 'hevc') return hevcProfile(config);
  return undefined;
}

// What a header can't settle is left out rather than guessed, as ffprobe
// leaves out what it can't read.
function stream(fields: ProbedStream): ProbedStream {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as ProbedStream;
}

// ---------------------------------------------------------------- Matroska

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const SEEK_HEAD = 0x114d9b74;
const SEEK = 0x4dbb;
const SEEK_ID = 0x53ab;
const SEEK_POSITION = 0x53ac;
const INFO = 0x1549a966;
const TIMESTAMP_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;
const CODEC_PRIVATE = 0x63a2;
const NAME = 0x536e;
const LANGUAGE = 0x22b59c;
const LANGUAGE_BCP47 = 0x22b59d;
const FLAG_DEFAULT = 0x88;
const FLAG_FORCED = 0x55aa;
const VIDEO = 0xe0;
const PIXEL_WIDTH = 0xb0;
const PIXEL_HEIGHT = 0xba;
const AUDIO = 0xe1;
const CHANNELS = 0x9f;
const CLUSTER = 0x1f43b675;

interface Vint {
  value: number;
  length: number;
  // All value bits set: an element of unknown size, such as a live stream's
  // Segment.
  unknown: boolean;
}

// An EBML variable-length integer at `offset`. An ID keeps its length marker;
// a size drops it.
function vint(bytes: Uint8Array, offset: number, keepMarker: boolean): Vint {
  const first = bytes[offset];
  if (first === undefined || first === 0) throw new Error('Bad EBML number');
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length++;
  if (offset + length > bytes.length) throw new Error('Cut-off EBML number');
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = bytes[offset + i];
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

interface Element {
  id: number;
  // Where its data starts, and its size; null when unknown.
  start: number;
  size: number | null;
}

function elementAt(bytes: Uint8Array, offset: number): Element {
  const id = vint(bytes, offset, true);
  const size = vint(bytes, offset + id.length, false);
  return {
    id: id.value,
    start: offset + id.length + size.length,
    size: size.unknown ? null : size.value,
  };
}

// The children of an element already read whole.
function* children(bytes: Uint8Array): Generator<[number, Uint8Array]> {
  let offset = 0;
  while (offset < bytes.length) {
    const element = elementAt(bytes, offset);
    const size = element.size ?? bytes.length - element.start;
    yield [element.id, bytes.subarray(element.start, element.start + size)];
    offset = element.start + size;
  }
}

function child(bytes: Uint8Array, id: number): Uint8Array | undefined {
  for (const [childId, data] of children(bytes)) {
    if (childId === id) return data;
  }
  return undefined;
}

function float(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length === 4) return view.getFloat32(0);
  if (bytes.length === 8) return view.getFloat64(0);
  return Number.NaN;
}

const MATROSKA_CODECS: [string, string][] = [
  ['V_MPEG4/ISO/AVC', 'h264'],
  ['V_MPEGH/ISO/HEVC', 'hevc'],
  ['V_AV1', 'av1'],
  ['V_VP9', 'vp9'],
  ['V_VP8', 'vp8'],
  ['V_MPEG4/ISO/', 'mpeg4'],
  ['V_MPEG4/MS/V3', 'msmpeg4v3'],
  ['V_MPEG2', 'mpeg2video'],
  ['V_MPEG1', 'mpeg1video'],
  ['V_THEORA', 'theora'],
  ['V_PRORES', 'prores'],
  ['A_AAC', 'aac'],
  ['A_AC3', 'ac3'],
  ['A_EAC3', 'eac3'],
  ['A_DTS', 'dts'],
  ['A_TRUEHD', 'truehd'],
  ['A_FLAC', 'flac'],
  ['A_OPUS', 'opus'],
  ['A_VORBIS', 'vorbis'],
  ['A_MPEG/L3', 'mp3'],
  ['A_MPEG/L2', 'mp2'],
  ['A_PCM/INT/LIT', 'pcm_s16le'],
  ['A_PCM/INT/BIG', 'pcm_s16be'],
  ['A_PCM/FLOAT', 'pcm_f32le'],
  ['A_ALAC', 'alac'],
  ['S_TEXT/UTF8', 'subrip'],
  ['S_TEXT/ASCII', 'subrip'],
  ['S_TEXT/ASS', 'ass'],
  ['S_TEXT/SSA', 'ass'],
  ['S_ASS', 'ass'],
  ['S_SSA', 'ass'],
  ['S_TEXT/WEBVTT', 'webvtt'],
  ['D_WEBVTT', 'webvtt'],
  ['S_HDMV/PGS', 'hdmv_pgs_subtitle'],
  ['S_VOBSUB', 'dvd_subtitle'],
  ['S_DVBSUB', 'dvb_subtitle'],
];

// Old AVI-style tracks name their codec with a FourCC inside CodecPrivate.
const FOURCC_CODECS: Record<string, string> = {
  XVID: 'mpeg4',
  DIVX: 'mpeg4',
  DX50: 'mpeg4',
  FMP4: 'mpeg4',
  MP4V: 'mpeg4',
  DIV3: 'msmpeg4v3',
  MP43: 'msmpeg4v3',
  H264: 'h264',
  AVC1: 'h264',
  X264: 'h264',
  WVC1: 'vc1',
  WMV3: 'wmv3',
  MPG2: 'mpeg2video',
};

const WAVE_FORMATS: Record<number, string> = {
  1: 'pcm_s16le',
  3: 'pcm_f32le',
  85: 'mp3',
  80: 'mp2',
  255: 'aac',
  5648: 'aac',
  8192: 'ac3',
  8193: 'dts',
  353: 'wmav2',
  354: 'wmapro',
};

function matroskaCodec(id: string, codecPrivate: Uint8Array | undefined) {
  if (id === 'V_MS/VFW/FOURCC' && codecPrivate && codecPrivate.length >= 20) {
    const fourcc = ascii(codecPrivate.subarray(16, 20)).toUpperCase();
    return FOURCC_CODECS[fourcc] ?? fourcc.toLowerCase();
  }
  if (id === 'A_MS/ACM' && codecPrivate && codecPrivate.length >= 2) {
    const tag = codecPrivate[0] | (codecPrivate[1] << 8);
    return WAVE_FORMATS[tag] ?? `0x${tag.toString(16)}`;
  }
  const known = MATROSKA_CODECS.find(([prefix]) => id.startsWith(prefix));
  return known ? known[1] : id.toLowerCase();
}

const MATROSKA_TYPES: Record<number, string> = {
  1: 'video',
  2: 'audio',
  17: 'subtitle',
};

function matroskaTrack(entry: Uint8Array): ProbedStream | null {
  const type =
    MATROSKA_TYPES[uint(child(entry, TRACK_TYPE) ?? new Uint8Array())];
  if (!type) return null;
  const codecPrivate = child(entry, CODEC_PRIVATE);
  const codec = matroskaCodec(
    ascii(child(entry, CODEC_ID) ?? new Uint8Array()),
    codecPrivate,
  );
  const video = type === 'video' ? child(entry, VIDEO) : undefined;
  const audio = type === 'audio' ? child(entry, AUDIO) : undefined;
  const width = video && child(video, PIXEL_WIDTH);
  const height = video && child(video, PIXEL_HEIGHT);
  const channels = audio && child(audio, CHANNELS);
  const bcp47 = child(entry, LANGUAGE_BCP47);
  const language = child(entry, LANGUAGE);
  const name = child(entry, NAME);
  const flagDefault = child(entry, FLAG_DEFAULT);
  const flagForced = child(entry, FLAG_FORCED);
  return stream({
    codec_type: type,
    codec_name: codec,
    profile: profileOf(codec, codecPrivate),
    width: width ? uint(width) : undefined,
    height: height ? uint(height) : undefined,
    channels: type === 'audio' ? (channels ? uint(channels) : 1) : undefined,
    tags: {
      // Matroska's default language is English when a track names none.
      language: bcp47 ? ascii(bcp47) : language ? ascii(language) : 'eng',
      ...(name ? { title: utf8(name) } : {}),
    },
    disposition: {
      default: flagDefault ? (uint(flagDefault) ? 1 : 0) : 1,
      forced: flagForced && uint(flagForced) ? 1 : 0,
    },
  });
}

async function readElement(
  blocks: Blocks,
  element: Element,
): Promise<Uint8Array> {
  if (element.size === null || element.size > MAX_ELEMENT_BYTES) {
    throw new Error('Header element too large');
  }
  const bytes = await blocks.bytes(element.start, element.size);
  if (bytes.length < element.size) throw new Error('Cut-off header');
  return bytes;
}

async function headerAt(blocks: Blocks, offset: number): Promise<Element> {
  // An ID is at most 4 bytes and a size at most 8.
  const element = elementAt(await blocks.bytes(offset, 12), 0);
  return { ...element, start: offset + element.start };
}

async function readMatroska(blocks: Blocks): Promise<MediaHeader | null> {
  const ebml = await headerAt(blocks, 0);
  if (ebml.id !== EBML || ebml.size === null) return null;
  const segmentOffset = ebml.start + ebml.size;
  const segment = await headerAt(blocks, segmentOffset);
  if (segment.id !== SEGMENT) return null;
  const segmentEnd =
    segment.size === null ? blocks.length : segment.start + segment.size;

  let info: Uint8Array | undefined;
  let tracks: Uint8Array | undefined;
  // Where a SeekHead says Info and Tracks are, for files that put them after
  // the first Cluster.
  const seeks = new Map<number, number>();

  let offset = segment.start;
  for (
    let step = 0;
    step < MAX_STEPS && offset < segmentEnd && !(info && tracks);
    step++
  ) {
    let element: Element;
    try {
      element = await headerAt(blocks, offset);
    } catch (err) {
      // Damage after the track list costs only the running time.
      if (tracks) break;
      throw err;
    }
    if (element.id === INFO) info = await readElement(blocks, element);
    else if (element.id === TRACKS) tracks = await readElement(blocks, element);
    else if (element.id === SEEK_HEAD) {
      for (const [id, seek] of children(await readElement(blocks, element))) {
        if (id !== SEEK) continue;
        const target = child(seek, SEEK_ID);
        const position = child(seek, SEEK_POSITION);
        if (target && position) seeks.set(uint(target), uint(position));
      }
    } else if (element.id === CLUSTER || element.size === null) break;
    if (element.size === null) break;
    offset = element.start + element.size;
  }

  for (const [id, wanted] of [
    [INFO, info],
    [TRACKS, tracks],
  ] as const) {
    const position = seeks.get(id);
    if (wanted || position === undefined) continue;
    const element = await headerAt(blocks, segment.start + position);
    if (element.id !== id) continue;
    if (id === INFO) info = await readElement(blocks, element);
    else tracks = await readElement(blocks, element);
  }
  if (!tracks) return null;

  let duration: number | null = null;
  if (info) {
    const scale = child(info, TIMESTAMP_SCALE);
    const value = child(info, DURATION);
    const seconds = value
      ? (float(value) * (scale ? uint(scale) : 1_000_000)) / 1e9
      : Number.NaN;
    if (Number.isFinite(seconds) && seconds > 0) duration = seconds;
  }
  const streams: ProbedStream[] = [];
  for (const [id, entry] of children(tracks)) {
    if (id !== TRACK_ENTRY) continue;
    const track = matroskaTrack(entry);
    if (track) streams.push(track);
  }
  return { container: 'matroska', duration, streams };
}

// --------------------------------------------------------------------- MP4

interface Box {
  type: string;
  // Where its content starts, and where it ends.
  start: number;
  end: number;
}

// The box at `offset` of `bytes`, which ends at `limit` (the parent's end).
function boxAt(bytes: Uint8Array, offset: number, limit: number): Box | null {
  if (offset + 8 > limit) return null;
  let size = uint(bytes.subarray(offset, offset + 4));
  const type = ascii(bytes.subarray(offset + 4, offset + 8));
  let start = offset + 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    size = uint(bytes.subarray(offset + 8, offset + 16));
    start = offset + 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < start - offset) return null;
  return { type, start, end: offset + size };
}

function* boxes(bytes: Uint8Array, from = 0, to = bytes.length) {
  for (let offset = from; ; ) {
    const box = boxAt(bytes, offset, to);
    if (!box || box.end > to) return;
    yield box;
    offset = box.end;
  }
}

function boxOf(bytes: Uint8Array, type: string, parent?: Box): Box | undefined {
  for (const box of boxes(bytes, parent?.start, parent?.end)) {
    if (box.type === type) return box;
  }
  return undefined;
}

// A path of nested boxes, such as mdia/minf/stbl.
function path(bytes: Uint8Array, parent: Box, ...types: string[]) {
  let box: Box | undefined = parent;
  for (const type of types) box = box && boxOf(bytes, type, box);
  return box;
}

const MP4_CODECS: Record<string, string> = {
  avc1: 'h264',
  avc3: 'h264',
  hvc1: 'hevc',
  hev1: 'hevc',
  dvh1: 'hevc',
  dvhe: 'hevc',
  av01: 'av1',
  vp09: 'vp9',
  vp08: 'vp8',
  mp4v: 'mpeg4',
  mp4a: 'aac',
  'ac-3': 'ac3',
  'ec-3': 'eac3',
  Opus: 'opus',
  fLaC: 'flac',
  '.mp3': 'mp3',
  dtsc: 'dts',
  dtsh: 'dts',
  dtsl: 'dts',
  dtse: 'dts',
  alac: 'alac',
  sowt: 'pcm_s16le',
  twos: 'pcm_s16be',
  lpcm: 'pcm_s16le',
  tx3g: 'mov_text',
  wvtt: 'webvtt',
  c608: 'eia_608',
  stpp: 'ttml',
};

// MPEG-4 audio says which codec it carries in its esds box.
const OBJECT_TYPES: Record<number, string> = {
  64: 'aac',
  102: 'aac',
  103: 'aac',
  104: 'aac',
  105: 'mp3',
  107: 'mp3',
  165: 'ac3',
  166: 'eac3',
  169: 'dts',
  170: 'dts',
  171: 'dts',
  172: 'dts',
  173: 'opus',
};

function esdsCodec(bytes: Uint8Array, esds: Box): string | undefined {
  let offset = esds.start + 4;
  const descriptor = (): number | undefined => {
    const tag = bytes[offset++];
    for (let i = 0; i < 4; i++) {
      if (!(bytes[offset++] & 0x80)) break;
    }
    return tag;
  };
  if (descriptor() !== 0x03) return undefined;
  const flags = bytes[offset + 2];
  offset += 3;
  if (flags & 0x80) offset += 2;
  if (flags & 0x40) offset += 1 + bytes[offset];
  if (flags & 0x20) offset += 2;
  if (descriptor() !== 0x04) return undefined;
  return OBJECT_TYPES[bytes[offset]];
}

const MP4_TYPES: Record<string, string> = {
  vide: 'video',
  soun: 'audio',
  sbtl: 'subtitle',
  subt: 'subtitle',
  text: 'subtitle',
  clcp: 'subtitle',
};

// ISO 639-2/T packed into 15 bits, as mdhd holds it.
function mp4Language(packed: number): string {
  if (packed === 0 || packed === 0x7fff) return 'und';
  return String.fromCharCode(
    ((packed >> 10) & 0x1f) + 0x60,
    ((packed >> 5) & 0x1f) + 0x60,
    (packed & 0x1f) + 0x60,
  );
}

function mp4Track(bytes: Uint8Array, trak: Box): ProbedStream | null {
  const hdlr = path(bytes, trak, 'mdia', 'hdlr');
  const type =
    hdlr && MP4_TYPES[ascii(bytes.subarray(hdlr.start + 8, hdlr.start + 12))];
  if (!type) return null;
  const stsd = path(bytes, trak, 'mdia', 'minf', 'stbl', 'stsd');
  // Version and flags, then the entry count, then the first entry.
  const entry = stsd && boxAt(bytes, stsd.start + 8, stsd.end);
  if (!entry) return null;
  // A QuickTime chapter list is a text track too, but has no tx3g entry.
  if (type === 'subtitle' && entry.type === 'text') return null;

  let codec = MP4_CODECS[entry.type] ?? entry.type.toLowerCase();
  let width: number | undefined;
  let height: number | undefined;
  let channels: number | undefined;
  let config: Uint8Array | undefined;
  if (type === 'video' && entry.start + 78 <= entry.end) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    width = view.getUint16(entry.start + 24);
    height = view.getUint16(entry.start + 26);
    const configBox = [...boxes(bytes, entry.start + 78, entry.end)].find(
      (box) => box.type === 'avcC' || box.type === 'hvcC',
    );
    if (configBox) config = bytes.subarray(configBox.start, configBox.end);
  } else if (type === 'audio' && entry.start + 28 <= entry.end) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    channels = view.getUint16(entry.start + 16);
    // QuickTime sound descriptions version 1 and 2 are longer.
    const version = view.getUint16(entry.start + 8);
    const childrenStart =
      entry.start + 28 + (version === 1 ? 16 : version === 2 ? 36 : 0);
    if (entry.type === 'mp4a') {
      const esds = [...boxes(bytes, childrenStart, entry.end)].find(
        (box) => box.type === 'esds',
      );
      codec = (esds && esdsCodec(bytes, esds)) ?? codec;
    }
    if (version === 2) channels = view.getUint32(entry.start + 40);
  }

  const mdhd = path(bytes, trak, 'mdia', 'mdhd');
  let language: string | undefined;
  if (mdhd) {
    const version = bytes[mdhd.start];
    const at = mdhd.start + (version === 1 ? 32 : 20);
    if (at + 2 <= mdhd.end)
      language = mp4Language(uint(bytes.subarray(at, at + 2)));
  }
  const tkhd = boxOf(bytes, 'tkhd', trak);
  const enabled = tkhd ? bytes[tkhd.start + 3] & 0x1 : 1;
  return stream({
    codec_type: type,
    codec_name: codec,
    profile: profileOf(codec, config),
    width,
    height,
    channels,
    tags: { language: language ?? 'und' },
    disposition: { default: enabled ? 1 : 0, forced: 0 },
  });
}

function mp4Duration(bytes: Uint8Array, moov: Box): number | null {
  const mvhd = boxOf(bytes, 'mvhd', moov);
  if (!mvhd) return null;
  const version = bytes[mvhd.start];
  const [scaleAt, durationAt, durationBytes] =
    version === 1 ? [20, 24, 8] : [12, 16, 4];
  const scale = uint(
    bytes.subarray(mvhd.start + scaleAt, mvhd.start + scaleAt + 4),
  );
  const duration = uint(
    bytes.subarray(
      mvhd.start + durationAt,
      mvhd.start + durationAt + durationBytes,
    ),
  );
  // All ones means unknown; a fragmented MP4 often says 0.
  if (!scale || !duration || duration === 2 ** (8 * durationBytes) - 1) {
    return null;
  }
  return duration / scale;
}

const MP4_TOP_LEVEL = new Set([
  'ftyp',
  'moov',
  'mdat',
  'free',
  'skip',
  'wide',
  'pdin',
  'uuid',
  'styp',
  'sidx',
  'moof',
  'mfra',
  'meta',
  'pnot',
]);

async function readMp4(blocks: Blocks): Promise<MediaHeader | null> {
  // Top-level boxes, from the start. A moov at the end is found by stepping
  // over mdat, which costs one small read near the end of the file.
  let offset = 0;
  for (let step = 0; step < MAX_STEPS && offset < blocks.length; step++) {
    const head = await blocks.bytes(offset, 16);
    const box = boxAt(head, 0, Math.min(head.length, blocks.length - offset));
    const size =
      box &&
      (uint(head.subarray(0, 4)) === 0 ? blocks.length - offset : box.end);
    if (!box || !size) return null;
    if (step === 0 && !MP4_TOP_LEVEL.has(box.type)) return null;
    if (box.type === 'moov') {
      if (size > MAX_ELEMENT_BYTES) throw new Error('Header box too large');
      const moov = await blocks.bytes(offset, size);
      if (moov.length < size) throw new Error('Cut-off header');
      const whole: Box = { type: 'moov', start: box.start, end: size };
      const streams: ProbedStream[] = [];
      for (const trak of boxes(moov, whole.start, whole.end)) {
        if (trak.type !== 'trak') continue;
        const track = mp4Track(moov, trak);
        if (track) streams.push(track);
      }
      return { container: 'mp4', duration: mp4Duration(moov, whole), streams };
    }
    offset += size;
  }
  return null;
}

// ------------------------------------------------------------------ public

// The header of an MKV, WebM, MP4, MOV or M4V file, recognised by its first
// bytes rather than its name. Null for any other kind of file. Throws when
// the header is damaged or larger than this reads.
export async function readMediaHeader(
  read: ByteReader,
  length: number,
): Promise<MediaHeader | null> {
  const blocks = new Blocks(read, length);
  const start = await blocks.bytes(0, 12);
  if (start.length < 12) return null;
  if (uint(start.subarray(0, 4)) === EBML) return readMatroska(blocks);
  if (MP4_TOP_LEVEL.has(ascii(start.subarray(4, 8)))) return readMp4(blocks);
  return null;
}
