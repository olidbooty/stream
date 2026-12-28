import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

// Test double for the WebTorrent client. Unit tests never join a real swarm:
// it would open ports and depend on the network. These fakes expose the subset
// of the WebTorrent 3 API the app uses; the `simulate*` methods are test-only
// and drive the events a real swarm would emit.

const DEFAULT_INFO_HASH = '0123456789abcdef0123456789abcdef01234567';

// Like the real client, take the info hash from a parsed torrent or a hex
// magnet link. Anything else (a .torrent buffer) gets the default.
function infoHashOf(torrentId: unknown): string | undefined {
  if (
    typeof torrentId === 'object' &&
    torrentId !== null &&
    'infoHash' in torrentId
  ) {
    return String(torrentId.infoHash).toLowerCase();
  }
  if (typeof torrentId === 'string') {
    return /xt=urn:btih:([0-9a-f]{40})/i.exec(torrentId)?.[1].toLowerCase();
  }
  return undefined;
}

type Callback = (err: Error | null) => void;
type TorrentCallback = (torrent: FakeTorrent) => void;

// Where a noPeers check found nothing. The real client checks each enabled
// source every 30 seconds.
export type FakeAnnounceType = 'tracker' | 'dht' | 'lsd' | 'ut_pex';

export interface FakeFileOptions {
  name: string;
  length?: number;
  path?: string;
  // MIME type; defaults from the extension, like the real file's.
  type?: string;
  // Bytes a read stream can serve before it waits, as the real one waits for
  // pieces that haven't arrived. Defaults to the whole file.
  available?: number;
  // Where the file starts in the torrent. simulateMetadata() sets it from the
  // files before it, like the real client.
  offset?: number;
  // The file's bytes, for tests that read real media (step 4.6). Without it
  // a read gives fakeFileBytes(), and length is required.
  content?: Uint8Array;
}

// A small stand-in for the `mime` package the real client uses.
const TYPES: Record<string, string> = {
  html: 'text/html',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  srt: 'application/x-subrip',
  vtt: 'text/vtt',
  webm: 'video/webm',
};

function typeOf(name: string): string {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return TYPES[ext] ?? 'application/octet-stream';
}

// The fake file's content: byte i is i % 256, so tests can check which part
// of the file they got without the fake holding it in memory.
export function fakeFileBytes(start: number, end: number): Buffer {
  const bytes = Buffer.alloc(end - start);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (start + i) % 256;
  return bytes;
}

const FAKE_CHUNK_BYTES = 16 * 1024;

export interface FakeReadStream {
  start: number;
  end: number;
  stream: Readable;
}

export interface FakeTorrentOptions {
  infoHash?: string;
  // The real add() options the server passes (Decision #4).
  path?: string;
  destroyStoreOnDestroy?: boolean;
  // Start with no file selected, so nothing downloads until select() (Decision #18).
  deselect?: boolean;
}

export interface FakeDestroyOptions {
  destroyStore?: boolean;
}

export class FakeFile {
  name: string;
  path: string;
  length: number;
  offset: number;
  downloaded = 0;
  progress = 0;
  // Every piece is on disk. Like the real file, an empty file is done at once.
  done: boolean;
  // Fake-only: the real file doesn't expose whether it is selected.
  selected = true;
  type: string;
  available: number;
  streamedTo: HTMLMediaElement | null = null;
  // Every stream createReadStream() opened, with the range it was asked for.
  readStreams: FakeReadStream[] = [];
  private readonly content?: Uint8Array;

  constructor({
    name,
    content,
    length = content?.length ?? 0,
    path = name,
    type = typeOf(name),
    available = length,
    offset = 0,
  }: FakeFileOptions) {
    this.name = name;
    this.offset = offset;
    this.path = path;
    this.length = length;
    this.type = type;
    this.available = available;
    this.done = length === 0;
    this.content = content;
  }

  // Like the real file, a falsy `end` (including 0) reads to the end of the
  // file, so callers asking for just the first byte must stop it themselves.
  createReadStream({ start = 0, end }: { start?: number; end?: number } = {}) {
    const last = end && end < this.length ? end : this.length - 1;
    let position = start;
    const stream = new Readable({
      read: () => {
        if (position > last) return void stream.push(null);
        const stop = Math.min(
          last + 1,
          this.available,
          position + FAKE_CHUNK_BYTES,
        );
        // Past `available`: wait forever, until the stream is destroyed.
        if (position >= stop) return;
        stream.push(
          this.content
            ? Buffer.from(this.content.subarray(position, stop))
            : fakeFileBytes(position, stop),
        );
        position = stop;
      },
    });
    this.readStreams.push({ start, end: last, stream });
    return stream;
  }

  select() {
    this.selected = true;
  }

  deselect() {
    this.selected = false;
  }

  streamTo<T extends HTMLMediaElement>(element: T): T {
    this.streamedTo = element;
    return element;
  }
}

// A connected peer, as torrent.wires lists them.
export class FakeWire {
  type: string;
  remoteAddress: string;
  remotePort: number;
  destroyed = false;
  private readonly torrent: FakeTorrent;

  constructor(torrent: FakeTorrent, address: string, type: string) {
    this.torrent = torrent;
    this.type = type;
    const colon = address.lastIndexOf(':');
    this.remoteAddress = address.slice(0, colon);
    this.remotePort = Number(address.slice(colon + 1));
  }

  // Like the real wire, closing it drops the peer.
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const { wires } = this.torrent;
    wires.splice(wires.indexOf(this), 1);
    this.torrent.numPeers -= 1;
  }
}

export class FakeTorrent extends EventEmitter {
  // Set by FakeWebTorrent.add(), like the real torrent's `client`.
  client: FakeWebTorrent | null = null;
  torrentId: unknown;
  infoHash: string;
  path: string | undefined;
  destroyStoreOnDestroy: boolean;
  deselect: boolean;
  magnetURI: string;
  name: string | undefined = undefined;
  files: FakeFile[] = [];
  length = 0;
  pieceLength = 16 * 1024;
  // Like the real one, null until the metadata is in; simulatePieces() fills it.
  bitfield: { get(index: number): boolean } | null = null;
  // Pieces simulatePieces() marked verified.
  verifiedPieces = new Set<number>();
  downloaded = 0;
  uploaded = 0;
  downloadSpeed = 0;
  uploadSpeed = 0;
  numPeers = 0;
  wires: FakeWire[] = [];
  // Web seed URLs, from the .torrent's url-list.
  urlList: string[] = [];
  addedWebSeeds: string[] = [];
  // Like the real torrent's: set by pause(), which only refuses new peers.
  paused = false;
  progress = 0;
  ready = false;
  // The real client stores the .torrent file here once metadata arrives.
  metadata: Uint8Array | null = null;
  done = false;
  destroyed = false;
  // Whether destroy() would have deleted the downloaded files.
  storeDestroyed = false;

  constructor(
    torrentId: unknown,
    {
      infoHash = infoHashOf(torrentId) ?? DEFAULT_INFO_HASH,
      path,
      destroyStoreOnDestroy = false,
      deselect = false,
    }: FakeTorrentOptions = {},
  ) {
    super();
    this.torrentId = torrentId;
    this.infoHash = infoHash;
    this.path = path;
    this.destroyStoreOnDestroy = destroyStoreOnDestroy;
    this.deselect = deselect;
    this.magnetURI =
      typeof torrentId === 'string'
        ? torrentId
        : `magnet:?xt=urn:btih:${infoHash}`;
  }

  // Metadata arrives: files become known and, unless `ready: false`, the
  // torrent is ready to stream. The real client can take a while between the
  // two while it verifies existing data; simulateReady() finishes that.
  simulateMetadata({
    name = 'fixture',
    files = [],
    ready = true,
    metadata = new Uint8Array(0),
  }: {
    name?: string;
    files?: (FakeFile | FakeFileOptions)[];
    ready?: boolean;
    // The .torrent file, which the real client keeps in torrent.metadata.
    metadata?: Uint8Array;
  } = {}): void {
    this.name = name;
    this.files = files.map((file) =>
      file instanceof FakeFile ? file : new FakeFile(file),
    );
    let offset = 0;
    for (const file of this.files) {
      file.selected = !this.deselect;
      file.offset = offset;
      offset += file.length;
    }
    this.length = this.files.reduce((total, file) => total + file.length, 0);
    this.metadata = metadata;
    this.bitfield = { get: (index) => this.verifiedPieces.has(index) };
    this.emit('metadata');
    if (ready) this.simulateReady();
  }

  simulateReady(): void {
    this.ready = true;
    this.emit('ready');
  }

  simulateDownload(
    bytes: number,
    {
      downloadSpeed = bytes,
      numPeers = this.numPeers,
    }: { downloadSpeed?: number; numPeers?: number } = {},
  ): void {
    this.downloaded = Math.min(this.length, this.downloaded + bytes);
    this.downloadSpeed = downloadSpeed;
    this.numPeers = numPeers;
    this.progress = this.length ? this.downloaded / this.length : 0;
    this.emit('download', bytes);
  }

  // Bytes of one file arrive. The file is done once all of its bytes are in,
  // and the torrent once every file is.
  simulateFileDownload(index: number, bytes: number): void {
    const file = this.files[index];
    const added = Math.min(bytes, file.length - file.downloaded);
    file.downloaded += added;
    file.progress = file.length ? file.downloaded / file.length : 0;
    if (!file.done && file.downloaded === file.length) {
      file.done = true;
    }
    this.simulateDownload(added);
    if (!this.done && this.files.every((each) => each.done)) {
      this.simulateDone();
    }
  }

  // Pieces, by their index in the torrent, are verified on disk.
  simulatePieces(indices: Iterable<number>): void {
    for (const index of indices) this.verifiedPieces.add(index);
  }

  simulateDone(): void {
    for (const file of this.files) {
      file.downloaded = file.length;
      file.progress = 1;
      file.done = true;
    }
    this.downloaded = this.length;
    this.progress = 1;
    this.done = true;
    this.emit('done');
  }

  simulateNoPeers(announceType: FakeAnnounceType = 'tracker'): void {
    this.emit('noPeers', announceType);
  }

  // Addresses (or WebRTC peers) passed to addPeer(), as discovery would.
  addedPeers: unknown[] = [];

  addPeer(peer: unknown, _source?: string): boolean {
    // The real torrent ignores new peers while paused.
    if (this.paused) return false;
    this.addedPeers.push(peer);
    this.emit('peer', peer);
    return true;
  }

  addWebSeed(url: string): void {
    this.addedWebSeeds.push(url);
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  // A peer connects: numPeers counts connected wires, as in the real client.
  // `type` is the real wire's: tcpOutgoing, utpIncoming, webrtc, webSeed...
  simulateWire(
    address = `127.0.0.1:${6881 + this.numPeers}`,
    type = 'tcpOutgoing',
  ): FakeWire {
    const wire = new FakeWire(this, address, type);
    this.wires.push(wire);
    this.numPeers += 1;
    this.emit('wire', wire, address);
    return wire;
  }

  // Like the real client, an error destroys the torrent (deleting its files
  // with destroyStoreOnDestroy) and removes it from client.torrents before
  // 'error' is emitted. With no 'error' listener it goes to the client instead.
  simulateError(error: Error | string = new Error('fake torrent error')): void {
    if (this.destroyed) return;
    const client = this.client;
    client?.detach(this);
    this.destroyed = true;
    this.storeDestroyed = this.destroyStoreOnDestroy;
    if (this.listenerCount('error') === 0 && client)
      client.emit('error', error);
    else this.emit('error', error);
    this.emit('close');
  }

  destroy(opts?: FakeDestroyOptions | Callback, callback?: Callback): void {
    const cb = typeof opts === 'function' ? opts : callback;
    const options = typeof opts === 'function' ? {} : (opts ?? {});
    if (this.destroyed) return void cb?.(null);
    this.destroyed = true;
    this.storeDestroyed = options.destroyStore ?? this.destroyStoreOnDestroy;
    this.emit('close');
    cb?.(null);
  }
}

export class FakeWebTorrent extends EventEmitter {
  static instances: FakeWebTorrent[] = [];
  // Whether utp-native loaded. Tests can set it to false.
  static UTP_SUPPORT = true;

  opts: Record<string, unknown>;
  torrents: FakeTorrent[] = [];
  destroyed = false;
  listening = false;
  torrentPort: number;
  dhtPort: number;

  constructor(opts: Record<string, unknown> = {}) {
    super();
    this.opts = opts;
    this.torrentPort = Number(opts.torrentPort) || 0;
    this.dhtPort = Number(opts.dhtPort) || 0;
    FakeWebTorrent.instances.push(this);
  }

  address(): { address: string; family: string; port: number } | null {
    return this.listening
      ? { address: '0.0.0.0', family: 'IPv4', port: this.torrentPort }
      : null;
  }

  // The real client emits 'listening' once its peer port is bound. Port 0 means
  // the OS picked one, so stand in a fixed port for it.
  simulateListening(port = this.torrentPort || 6881): void {
    this.torrentPort = port;
    this.listening = true;
    this.emit('listening');
  }

  get downloadSpeed(): number {
    return this.torrents.reduce(
      (total, torrent) => total + torrent.downloadSpeed,
      0,
    );
  }

  get uploadSpeed(): number {
    return this.torrents.reduce(
      (total, torrent) => total + torrent.uploadSpeed,
      0,
    );
  }

  get progress(): number {
    const length = this.torrents.reduce(
      (total, torrent) => total + torrent.length,
      0,
    );
    const downloaded = this.torrents.reduce(
      (total, torrent) => total + torrent.downloaded,
      0,
    );
    return length ? downloaded / length : 0;
  }

  add(
    torrentId: unknown,
    opts?: FakeTorrentOptions | TorrentCallback,
    ontorrent?: TorrentCallback,
  ): FakeTorrent {
    const options = typeof opts === 'function' ? {} : (opts ?? {});
    const callback = typeof opts === 'function' ? opts : ontorrent;
    const torrent = new FakeTorrent(torrentId, options);
    torrent.client = this;

    this.torrents.push(torrent);
    // The real torrent waits for the peer port with a one-off listener.
    if (!this.listening) this.once('listening', () => {});
    if (callback) torrent.once('ready', () => callback(torrent));
    this.emit('add', torrent);
    torrent.once('ready', () => this.emit('torrent', torrent));
    return torrent;
  }

  // Like the real client, get() and remove() are async.
  async get(torrentId: unknown): Promise<FakeTorrent | null> {
    return this.find(torrentId);
  }

  private find(torrentId: unknown): FakeTorrent | null {
    return (
      this.torrents.find(
        (torrent) =>
          torrent === torrentId ||
          torrent.infoHash === torrentId ||
          torrent.magnetURI === torrentId,
      ) ?? null
    );
  }

  // Rejects for an unknown torrent; reports the destroy through the callback.
  async remove(
    torrentId: unknown,
    opts?: FakeDestroyOptions | Callback,
    callback?: Callback,
  ): Promise<void> {
    const cb = typeof opts === 'function' ? opts : callback;
    const options = typeof opts === 'function' ? {} : (opts ?? {});
    const torrent = this.find(torrentId);
    if (!torrent) throw new Error(`No torrent with id ${String(torrentId)}`);
    this.detach(torrent);
    torrent.destroy(options);
    cb?.(null);
  }

  // Drops a torrent from the list and emits 'remove', as the real client's
  // _remove() does for both remove() and a torrent that failed.
  detach(torrent: FakeTorrent): void {
    const index = this.torrents.indexOf(torrent);
    if (index === -1) return;
    this.torrents.splice(index, 1);
    this.emit('remove', torrent);
  }

  destroy(callback?: Callback): void {
    for (const torrent of this.torrents) torrent.destroy();
    this.torrents = [];
    this.destroyed = true;
    this.listening = false;
    callback?.(null);
  }

  simulateError(error: Error = new Error('fake client error')): void {
    this.emit('error', error);
  }

  // Call in afterEach so instances don't leak between tests.
  static reset(): void {
    FakeWebTorrent.instances = [];
  }
}

export default FakeWebTorrent;
