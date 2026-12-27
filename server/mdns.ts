import { createSocket, type RemoteInfo } from 'node:dgram';
import * as dnsPacket from 'dns-packet';
import { interfaceFor, type LanInterface } from './network.js';

// Step 5.2: mDNS (multicast DNS), so other devices on the home network can
// open http://stream.local:1234 instead of the machine's IP address. Macs,
// iPhones and most recent Android phones ask the network for any name ending
// in .local by multicasting a DNS query to 224.0.0.251:5353; the server
// answers queries for its own name with the address of the interface the
// query arrived through. Like SSDP (server/ssdp.ts), it only answers devices
// on one of the machine's LAN networks (Decision #40).

export const MDNS_ADDRESS = '224.0.0.251';
export const MDNS_PORT = 5353;

export const DEFAULT_NAME = 'stream';
// Seconds a device may cache the address. RFC 6762 recommends 120 for
// address records.
const TTL = 120;
// Answers to one-shot queries (not from port 5353) must not be cached for
// long (RFC 6762 section 6.7).
const LEGACY_TTL = 10;
// How long to wait for another device to answer for the name before taking
// it. RFC 6762 probes three times 250 ms apart; this sends the query twice
// and waits the same 750 ms in all.
const PROBE_WAIT_MS = 750;
const PROBE_REPEAT_MS = 250;
// Try stream.local, stream-2.local, ... stream-9.local.
const MAX_SUFFIX = 9;
// The announcement is sent twice, a second apart (RFC 6762 section 8.3).
const ANNOUNCE_REPEAT_MS = 1000;

// The question classes that ask for an internet address. dns-packet reads a
// question with the unicast-response bit (QU) set as UNKNOWN_<n>.
const CLASSES = new Set([
  undefined,
  'IN',
  'ANY',
  `UNKNOWN_${0x8001}`,
  `UNKNOWN_${0x80ff}`,
]);

// MDNS=0 turns stream.local off; it is on by default.
export function mdnsEnabled(value: string | undefined): boolean {
  if (value === undefined || value === '' || value === '1') return true;
  if (value === '0') return false;
  throw new Error(`MDNS must be 1 or 0, got "${value}"`);
}

export function hostName(label: string, attempt = 1): string {
  return `${attempt === 1 ? label : `${label}-${attempt}`}.local`;
}

function sameName(a: string, b: string): boolean {
  // DNS names are case-insensitive; some resolvers add the root dot.
  return a.replace(/\.$/, '').toLowerCase() === b.toLowerCase();
}

// Whether a query asks for this name's address: A or ANY. AAAA questions get
// an answer too, saying there is no IPv6 address, so a phone doesn't wait for
// one.
export function asksFor(
  packet: dnsPacket.Packet,
  name: string,
): { address: boolean; ipv6: boolean } {
  let address = false;
  let ipv6 = false;
  for (const question of packet.questions ?? []) {
    if (!sameName(question.name, name)) continue;
    if (!CLASSES.has(question.class)) continue;
    // The types leave out ANY, which dns-packet reads and writes.
    const type: string = question.type;
    if (type === 'A' || type === 'ANY') address = true;
    if (type === 'AAAA') ipv6 = true;
  }
  return { address, ipv6 };
}

// Whether another device's answer claims the name, e.g. a second copy of
// stream elsewhere on the network.
export function claims(packet: dnsPacket.Packet, name: string): boolean {
  return [...(packet.answers ?? []), ...(packet.additionals ?? [])].some(
    (answer) => sameName(answer.name, name),
  );
}

// The answer for a name: its address, plus a record saying it has only an
// IPv4 address. ttl 0 is the goodbye that tells devices to forget it.
export function addressRecords(
  name: string,
  address: string,
  ttl: number,
  flush = true,
): dnsPacket.Answer[] {
  return [
    { name, type: 'A', class: 'IN', ttl, flush, data: address },
    {
      name,
      type: 'NSEC',
      class: 'IN',
      ttl,
      flush,
      data: { nextDomain: name, rrtypes: ['A'] },
    },
  ];
}

export function response(
  answers: dnsPacket.Answer[],
  query?: { id?: number; questions?: dnsPacket.Question[] },
): Buffer {
  return dnsPacket.encode({
    type: 'response',
    // mDNS answers carry id 0, except answers to one-shot queries, which
    // echo the query's id and question (RFC 6762 section 6.7).
    id: query?.id ?? 0,
    flags: dnsPacket.AUTHORITATIVE_ANSWER,
    questions: query?.questions ?? [],
    answers,
  });
}

export function probe(name: string): Buffer {
  return dnsPacket.encode({
    type: 'query',
    id: 0,
    questions: [{ name, type: 'ANY' as dnsPacket.RecordType, class: 'IN' }],
  });
}

// The parts of a dgram socket MdnsResponder uses, so tests can pass a fake.
export interface MdnsSocket {
  on(
    event: 'message',
    listener: (msg: Buffer, rinfo: RemoteInfo) => void,
  ): void;
  on(event: 'error', listener: (err: Error) => void): void;
  bind(port: number, callback: () => void): void;
  addMembership(group: string, iface: string): void;
  setMulticastInterface(iface: string): void;
  setMulticastTTL(ttl: number): void;
  send(
    msg: Buffer,
    port: number,
    address: string,
    callback: (err: Error | null) => void,
  ): void;
  close(callback?: () => void): void;
}

export interface MdnsOptions {
  // The name before .local.
  label?: string;
  // The interfaces to answer through; read again for each query, so a
  // network that comes up later is answered on.
  interfaces: () => LanInterface[];
  createSocket?: () => MdnsSocket;
  wait?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export class MdnsResponder {
  private readonly options: Required<MdnsOptions>;
  private socket: MdnsSocket | undefined;
  private readonly joined = new Set<string>();
  private readonly logged = new Set<string>();
  // The name answered for, once probing found it free.
  private claimed: string | undefined;
  // The name being probed, and whether another device answered for it.
  private probing: { name: string; taken: boolean } | undefined;
  // Sends switch the multicast interface, so they go one at a time.
  private sending: Promise<void> = Promise.resolve();

  constructor(options: MdnsOptions) {
    this.options = {
      label: DEFAULT_NAME,
      createSocket: () =>
        createSocket({ type: 'udp4', reuseAddr: true }) as MdnsSocket,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()),
      log: console.log,
      ...options,
    };
  }

  get name(): string | undefined {
    return this.claimed;
  }

  // Binds the mDNS port, finds a name no other device answers for and
  // announces it. Resolves the name (stream.local, or stream-2.local if that
  // is taken), or null, after logging why, if the port can't be used; the
  // rest of the server runs on.
  async start(): Promise<string | null> {
    if (this.socket) return this.claimed ?? null;
    const socket = this.options.createSocket();
    const bound = await new Promise<boolean>((resolve) => {
      let ready = false;
      socket.on('error', (err) => {
        this.options.log(
          `stream.local off: mDNS socket failed: ${err.message}`,
        );
        this.socket = undefined;
        this.claimed = undefined;
        socket.close();
        if (!ready) resolve(false);
      });
      socket.on('message', (msg, rinfo) => this.onMessage(msg, rinfo));
      // macOS's own mDNS responder holds the port too; reuseAddr shares it.
      socket.bind(MDNS_PORT, () => {
        ready = true;
        this.socket = socket;
        this.logged.clear();
        // RFC 6762 section 11: mDNS packets go out with an IP TTL of 255.
        socket.setMulticastTTL(255);
        resolve(true);
      });
    });
    if (!bound) return null;

    for (let attempt = 1; attempt <= MAX_SUFFIX; attempt++) {
      const name = hostName(this.options.label, attempt);
      if (await this.isFree(name)) {
        if (!this.socket) return null;
        this.claimed = name;
        await this.announce(name);
        return name;
      }
      if (!this.socket) return null;
      this.options.log(`mDNS: another device answers for ${name}`);
    }
    this.options.log(
      `stream.local off: ${hostName(this.options.label)} to ${hostName(this.options.label, MAX_SUFFIX)} are all taken`,
    );
    await this.stop();
    return null;
  }

  // Asks the network for the name and waits for anyone else to answer.
  private async isFree(name: string): Promise<boolean> {
    this.probing = { name, taken: false };
    const interfaces = this.join();
    for (const iface of interfaces) {
      this.queue(probe(name), MDNS_PORT, MDNS_ADDRESS, iface.address);
    }
    await this.options.wait(PROBE_REPEAT_MS);
    for (const iface of interfaces) {
      this.queue(probe(name), MDNS_PORT, MDNS_ADDRESS, iface.address);
    }
    await this.options.wait(PROBE_WAIT_MS - PROBE_REPEAT_MS);
    const { taken } = this.probing;
    this.probing = undefined;
    return !taken;
  }

  private async announce(name: string): Promise<void> {
    this.multicast(name, TTL);
    await this.options.wait(ANNOUNCE_REPEAT_MS);
    if (this.claimed === name) this.multicast(name, TTL);
    await this.sending;
  }

  // Tells devices to forget the name and closes the socket.
  async stop(): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    if (this.claimed) {
      this.multicast(this.claimed, 0);
      await this.sending;
    }
    this.claimed = undefined;
    this.socket = undefined;
    this.joined.clear();
    await new Promise<void>((resolve) => socket.close(() => resolve()));
  }

  private join(): LanInterface[] {
    const interfaces = this.options.interfaces();
    for (const { address } of interfaces) {
      if (this.joined.has(address)) continue;
      try {
        this.socket?.addMembership(MDNS_ADDRESS, address);
        this.joined.add(address);
      } catch (err) {
        this.options.log(
          `mDNS: can't listen for name lookups on ${address}: ${(err as Error).message}`,
        );
      }
    }
    return interfaces;
  }

  // The name's address on each interface, through that interface.
  private multicast(name: string, ttl: number): void {
    for (const iface of this.join()) {
      this.queue(
        response(addressRecords(name, iface.address, ttl)),
        MDNS_PORT,
        MDNS_ADDRESS,
        iface.address,
      );
    }
  }

  private queue(
    msg: Buffer,
    port: number,
    address: string,
    multicastInterface?: string,
  ): void {
    this.sending = this.sending.then(
      () =>
        new Promise<void>((resolve) => {
          const socket = this.socket;
          if (!socket) return resolve();
          try {
            if (multicastInterface) {
              socket.setMulticastInterface(multicastInterface);
            }
            socket.send(msg, port, address, (err) => {
              if (err) this.sendFailed(address, multicastInterface, err);
              resolve();
            });
          } catch (err) {
            this.sendFailed(address, multicastInterface, err as Error);
            resolve();
          }
        }),
    );
  }

  private logOnce(key: string, message: string): void {
    if (this.logged.has(key)) return;
    this.logged.add(key);
    this.options.log(message);
  }

  private sendFailed(
    address: string,
    via: string | undefined,
    err: Error & { code?: string },
  ): void {
    const code = err.code ?? err.message;
    // The same macOS Local Network block as SSDP's (server/ssdp.ts).
    const hint =
      code === 'EHOSTUNREACH' || code === 'EPERM' || code === 'EACCES'
        ? ' (on a Mac, allow Local Network access for the app the server runs in: System Settings > Privacy & Security > Local Network, then restart the server in a new window)'
        : '';
    this.logOnce(
      `send ${address} ${via ?? ''} ${code}`,
      `mDNS: can't send to ${address}${via ? ` via ${via}` : ''}: ${err.message}${hint}`,
    );
  }

  private onMessage(msg: Buffer, rinfo: RemoteInfo): void {
    let packet: dnsPacket.Packet;
    try {
      packet = dnsPacket.decode(msg);
    } catch {
      return;
    }
    if (packet.type === 'response') {
      // Our own announcements come back through multicast loopback, but
      // only once a name is claimed, and never for the name being probed.
      if (this.probing && claims(packet, this.probing.name)) {
        this.probing.taken = true;
      }
      return;
    }
    const name = this.claimed;
    if (!name) return;
    const asked = asksFor(packet, name);
    if (!asked.address && !asked.ipv6) return;
    const iface = interfaceFor(this.options.interfaces(), rinfo.address);
    if (!iface) {
      this.logOnce(
        `query ${rinfo.address}`,
        `mDNS: ignoring a lookup of ${name} from ${rinfo.address}, which isn't on this machine's networks`,
      );
      return;
    }
    this.logOnce(
      `query ${rinfo.address}`,
      `mDNS: answering a lookup of ${name} from ${rinfo.address}`,
    );
    if (rinfo.port === MDNS_PORT) {
      // A device's own mDNS responder: answer to everyone, so other devices
      // cache it too.
      this.queue(
        response(addressRecords(name, iface.address, TTL)),
        MDNS_PORT,
        MDNS_ADDRESS,
        iface.address,
      );
    } else {
      // A one-shot lookup from another port gets a direct answer.
      this.queue(
        response(addressRecords(name, iface.address, LEGACY_TTL, false), {
          id: packet.id,
          questions: packet.questions,
        }),
        rinfo.port,
        rinfo.address,
      );
    }
  }
}
