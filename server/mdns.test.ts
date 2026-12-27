import type { RemoteInfo } from 'node:dgram';
import * as dnsPacket from 'dns-packet';
import { describe, expect, it, vi } from 'vitest';
import {
  addressRecords,
  asksFor,
  claims,
  hostName,
  MDNS_ADDRESS,
  MDNS_PORT,
  MdnsResponder,
  type MdnsSocket,
  mdnsEnabled,
  probe,
  response,
} from './mdns.js';

// The types leave out ANY, which dns-packet reads and writes.
const ANY = 'ANY' as dnsPacket.RecordType;
const HOME = { address: '192.168.1.20', netmask: '255.255.255.0' };
const PHONE: RemoteInfo = {
  address: '192.168.1.42',
  port: MDNS_PORT,
  family: 'IPv4',
  size: 0,
};

function query(name: string, type: dnsPacket.RecordType = 'A', id = 0): Buffer {
  return dnsPacket.encode({
    type: 'query',
    id,
    questions: [{ name, type, class: 'IN' }],
  });
}

interface Sent {
  packet: dnsPacket.Packet;
  port: number;
  address: string;
  via: string | undefined;
}

class FakeSocket implements MdnsSocket {
  sent: Sent[] = [];
  memberships: string[] = [];
  closed = false;
  failSend: (Error & { code?: string }) | null = null;
  private via: string | undefined;
  private listeners: {
    message?: (msg: Buffer, rinfo: RemoteInfo) => void;
    error?: (err: Error) => void;
  } = {};
  on(event: 'message' | 'error', listener: never): void {
    this.listeners[event] = listener;
  }
  bind(_port: number, callback: () => void): void {
    queueMicrotask(callback);
  }
  addMembership(_group: string, iface: string): void {
    this.memberships.push(iface);
  }
  setMulticastInterface(iface: string): void {
    this.via = iface;
  }
  setMulticastTTL(): void {}
  send(
    msg: Buffer,
    port: number,
    address: string,
    callback: (err: Error | null) => void,
  ): void {
    this.sent.push({
      packet: dnsPacket.decode(msg),
      port,
      address,
      via: this.via,
    });
    queueMicrotask(() => callback(this.failSend));
  }
  close(callback?: () => void): void {
    this.closed = true;
    callback?.();
  }
  receive(msg: Buffer, rinfo: RemoteInfo = PHONE): void {
    this.listeners.message?.(msg, rinfo);
  }
  fail(err: Error): void {
    this.listeners.error?.(err);
  }
}

function setup({ onWait }: { onWait?: (socket: FakeSocket) => void } = {}): {
  socket: FakeSocket;
  responder: MdnsResponder;
  log: ReturnType<typeof vi.fn>;
} {
  const socket = new FakeSocket();
  const log = vi.fn();
  const responder = new MdnsResponder({
    interfaces: () => [HOME],
    createSocket: () => socket,
    wait: async () => onWait?.(socket),
    log,
  });
  return { socket, responder, log };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('mdnsEnabled', () => {
  it('is on unless MDNS=0', () => {
    expect(mdnsEnabled(undefined)).toBe(true);
    expect(mdnsEnabled('')).toBe(true);
    expect(mdnsEnabled('1')).toBe(true);
    expect(mdnsEnabled('0')).toBe(false);
    expect(() => mdnsEnabled('no')).toThrow('MDNS must be 1 or 0');
  });
});

describe('hostName', () => {
  it('numbers the name after the first attempt', () => {
    expect(hostName('stream')).toBe('stream.local');
    expect(hostName('stream', 2)).toBe('stream-2.local');
  });
});

describe('asksFor', () => {
  it('matches A, ANY and AAAA questions for the name, in any case', () => {
    const decode = (msg: Buffer) => dnsPacket.decode(msg);
    expect(asksFor(decode(query('stream.local')), 'stream.local')).toEqual({
      address: true,
      ipv6: false,
    });
    expect(
      asksFor(decode(query('Stream.Local', ANY)), 'stream.local').address,
    ).toBe(true);
    expect(
      asksFor(decode(query('stream.local', 'AAAA')), 'stream.local'),
    ).toEqual({ address: false, ipv6: true });
  });

  it('ignores other names and record types', () => {
    const decode = (msg: Buffer) => dnsPacket.decode(msg);
    expect(asksFor(decode(query('tv.local')), 'stream.local')).toEqual({
      address: false,
      ipv6: false,
    });
    expect(
      asksFor(decode(query('stream.local', 'TXT')), 'stream.local').address,
    ).toBe(false);
  });

  it('matches a question asking for a unicast answer (the QU bit)', () => {
    const msg = query('stream.local');
    // The class is the last two bytes of the only question.
    msg.writeUInt16BE(0x8001, msg.length - 2);
    expect(asksFor(dnsPacket.decode(msg), 'stream.local').address).toBe(true);
  });
});

describe('claims', () => {
  it('spots another device answering for the name', () => {
    const answer = dnsPacket.decode(
      response(addressRecords('stream.local', '192.168.1.9', 120)),
    );
    expect(claims(answer, 'stream.local')).toBe(true);
    expect(claims(answer, 'stream-2.local')).toBe(false);
  });
});

describe('MdnsResponder', () => {
  it('probes for the name, then announces its address twice', async () => {
    const { socket, responder } = setup();
    await expect(responder.start()).resolves.toBe('stream.local');
    expect(responder.name).toBe('stream.local');
    expect(socket.memberships).toEqual([HOME.address]);

    const probes = socket.sent.filter(({ packet }) => packet.type === 'query');
    expect(probes).toHaveLength(2);
    expect(probes[0]).toMatchObject({
      address: MDNS_ADDRESS,
      port: MDNS_PORT,
      via: HOME.address,
    });
    expect(probes[0].packet.questions?.[0]).toMatchObject({
      name: 'stream.local',
      type: 'ANY',
    });

    const announcements = socket.sent.filter(
      ({ packet }) => packet.type === 'response',
    );
    expect(announcements).toHaveLength(2);
    expect(announcements[0].packet.answers?.[0]).toMatchObject({
      name: 'stream.local',
      type: 'A',
      ttl: 120,
      flush: true,
      data: HOME.address,
    });
    expect(announcements[0].packet.answers?.[1]).toMatchObject({
      type: 'NSEC',
      data: { rrtypes: ['A'] },
    });
  });

  it('takes stream-2.local when another device answers for stream.local', async () => {
    let first = true;
    const { socket, responder, log } = setup({
      onWait: (socket) => {
        if (!first) return;
        first = false;
        socket.receive(
          response(addressRecords('stream.local', '192.168.1.9', 120)),
          { ...PHONE, address: '192.168.1.9' },
        );
      },
    });
    await expect(responder.start()).resolves.toBe('stream-2.local');
    expect(log).toHaveBeenCalledWith(
      'mDNS: another device answers for stream.local',
    );
    expect(socket.sent.at(-1)?.packet.answers?.[0]?.name).toBe(
      'stream-2.local',
    );
  });

  it('answers a phone with the address on its network, to the group', async () => {
    const { socket, responder, log } = setup();
    await responder.start();
    socket.sent = [];
    socket.receive(query('stream.local'));
    await settle();
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]).toMatchObject({
      address: MDNS_ADDRESS,
      port: MDNS_PORT,
      via: HOME.address,
    });
    expect(socket.sent[0].packet.answers?.[0]).toMatchObject({
      type: 'A',
      data: HOME.address,
    });
    expect(log).toHaveBeenCalledWith(
      'mDNS: answering a lookup of stream.local from 192.168.1.42',
    );
  });

  it('answers a one-shot lookup directly, echoing its id and question', async () => {
    const { socket, responder } = setup();
    await responder.start();
    socket.sent = [];
    socket.receive(query('stream.local', 'A', 4321), {
      ...PHONE,
      port: 50000,
    });
    await settle();
    expect(socket.sent[0]).toMatchObject({
      address: PHONE.address,
      port: 50000,
    });
    expect(socket.sent[0].packet.id).toBe(4321);
    expect(socket.sent[0].packet.questions?.[0]?.name).toBe('stream.local');
    expect(socket.sent[0].packet.answers?.[0]).toMatchObject({
      ttl: 10,
      flush: false,
    });
  });

  it('ignores other names, and devices on other networks', async () => {
    const { socket, responder, log } = setup();
    await responder.start();
    socket.sent = [];
    socket.receive(query('printer.local'));
    socket.receive(query('stream.local'), { ...PHONE, address: '10.0.0.5' });
    socket.receive(Buffer.from('garbage'));
    await settle();
    expect(socket.sent).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      "mDNS: ignoring a lookup of stream.local from 10.0.0.5, which isn't on this machine's networks",
    );
  });

  it('says goodbye with a zero TTL and closes the socket on stop', async () => {
    const { socket, responder } = setup();
    await responder.start();
    socket.sent = [];
    await responder.stop();
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0].packet.answers?.[0]).toMatchObject({
      name: 'stream.local',
      ttl: 0,
    });
    expect(socket.closed).toBe(true);
    expect(responder.name).toBeUndefined();
  });

  it('logs a failed send once, with the Mac Local Network hint', async () => {
    const { socket, responder, log } = setup();
    socket.failSend = Object.assign(new Error('send EHOSTUNREACH'), {
      code: 'EHOSTUNREACH',
    });
    await responder.start();
    const failures = log.mock.calls.filter(([message]) =>
      String(message).startsWith("mDNS: can't send"),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0][0]).toContain('Local Network');
  });

  it('resolves null if the port fails, and the rest of the server runs on', async () => {
    const socket = new FakeSocket();
    socket.bind = () => {
      queueMicrotask(() =>
        socket.fail(new Error('bind EADDRINUSE 0.0.0.0:5353')),
      );
    };
    const log = vi.fn();
    const responder = new MdnsResponder({
      interfaces: () => [HOME],
      createSocket: () => socket,
      log,
    });
    await expect(responder.start()).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith(
      'stream.local off: mDNS socket failed: bind EADDRINUSE 0.0.0.0:5353',
    );
  });

  it('encodes a probe for the name', () => {
    expect(dnsPacket.decode(probe('stream.local')).questions).toEqual([
      { name: 'stream.local', type: 'ANY', class: 'IN' },
    ]);
  });
});
