import { EventEmitter } from 'node:events';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_MS,
  caffeinate,
  GRACE_MS,
  KeepAwake,
  keepAwakeEnabled,
  keepAwakeMiddleware,
} from './keep-awake.js';

function blocker() {
  const releases: number[] = [];
  let held = 0;
  const block = vi.fn(() => {
    const n = ++held;
    return { release: () => releases.push(n) };
  });
  return { block, releases };
}

describe('keepAwakeEnabled', () => {
  it('is on by default on macOS only', () => {
    expect(keepAwakeEnabled(undefined, 'darwin')).toBe(true);
    expect(keepAwakeEnabled('', 'darwin')).toBe(true);
    expect(keepAwakeEnabled('1', 'darwin')).toBe(true);
    expect(keepAwakeEnabled(undefined, 'linux')).toBe(false);
    expect(keepAwakeEnabled('1', 'win32')).toBe(false);
  });

  it('is off with KEEP_AWAKE=0', () => {
    expect(keepAwakeEnabled('0', 'darwin')).toBe(false);
  });

  it('refuses other values', () => {
    expect(() => keepAwakeEnabled('yes', 'darwin')).toThrow(
      'KEEP_AWAKE must be 1 or 0, got "yes"',
    );
  });
});

describe('KeepAwake', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function keepAwake(block: () => { release(): void } | undefined) {
    return new KeepAwake({ block, now: Date.now, log: () => {} });
  }

  it('blocks sleep once when streams start', () => {
    const { block } = blocker();
    const awake = keepAwake(block);

    awake.watch(() => 0);
    awake.watch(() => 0);

    expect(block).toHaveBeenCalledTimes(1);
    expect(awake.awake).toBe(true);
    expect(awake.watching).toBe(2);
  });

  it('keeps sleep blocked while bytes are sent', () => {
    const { block, releases } = blocker();
    const awake = keepAwake(block);
    let sent = 0;
    awake.watch(() => sent);

    for (let elapsed = 0; elapsed < 3 * GRACE_MS; elapsed += CHECK_MS) {
      sent += 1000;
      vi.advanceTimersByTime(CHECK_MS);
    }

    expect(releases).toEqual([]);
    expect(awake.awake).toBe(true);
  });

  it('lets the computer sleep once an open stream stops sending', () => {
    // A paused player keeps its connection but stops reading.
    const { block, releases } = blocker();
    const awake = keepAwake(block);
    awake.watch(() => 5000);

    vi.advanceTimersByTime(GRACE_MS - CHECK_MS);
    expect(releases).toEqual([]);
    vi.advanceTimersByTime(CHECK_MS);

    expect(releases).toEqual([1]);
    expect(awake.awake).toBe(false);
  });

  it('waits the grace period after the last stream closes', () => {
    // Players read in bursts and reconnect to seek.
    const { block, releases } = blocker();
    const awake = keepAwake(block);
    const done = awake.watch(() => 0);
    vi.advanceTimersByTime(GRACE_MS / 2);
    done();

    vi.advanceTimersByTime(GRACE_MS - CHECK_MS);
    expect(releases).toEqual([]);
    vi.advanceTimersByTime(CHECK_MS);

    expect(releases).toEqual([1]);
    expect(awake.watching).toBe(0);
  });

  it('blocks sleep again when someone starts watching later', () => {
    const { block, releases } = blocker();
    const awake = keepAwake(block);
    awake.watch(() => 0)();
    vi.advanceTimersByTime(GRACE_MS);

    awake.watch(() => 0);

    expect(releases).toEqual([1]);
    expect(block).toHaveBeenCalledTimes(2);
    expect(awake.awake).toBe(true);
  });

  it('tries again next time when sleep could not be blocked', () => {
    const block = vi.fn(() => undefined);
    const awake = keepAwake(block);

    awake.watch(() => 0);
    awake.watch(() => 0);

    expect(block).toHaveBeenCalledTimes(2);
    expect(awake.awake).toBe(false);
  });

  it('releases at once on stop and stays off', () => {
    const { block, releases } = blocker();
    const awake = keepAwake(block);
    awake.watch(() => 0);

    awake.stop();
    awake.watch(() => 0);

    expect(releases).toEqual([1]);
    expect(block).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('keepAwakeMiddleware', () => {
  // How many streams were open while each request was answered.
  let seen: number[];
  beforeEach(() => {
    seen = [];
  });

  function app(awake: KeepAwake) {
    const app = express();
    app.use(keepAwakeMiddleware(awake));
    app.use((_req, res) => {
      seen.push(awake.watching);
      res.send('video');
    });
    return app;
  }

  it('counts torrent and media folder streams as watching', async () => {
    const { block } = blocker();
    const awake = new KeepAwake({ block, log: () => {} });

    await request(app(awake)).get('/api/torrents/abc/files/0/stream?play');
    await request(app(awake)).get('/api/media/files/x1/stream');

    expect(seen).toEqual([1, 1]);
    expect(block).toHaveBeenCalledTimes(1);
    expect(awake.watching).toBe(0);
    awake.stop();
  });

  it('reads the bytes this response sent on its socket', async () => {
    const awake = new KeepAwake({ block: () => undefined, log: () => {} });
    const watch = vi.spyOn(awake, 'watch');
    const server = express()
      .use(keepAwakeMiddleware(awake))
      .use((_req, res) => {
        res.send('x'.repeat(10_000));
      });

    // Two requests on one kept-alive connection, as players send.
    const agent = request.agent(server);
    await agent.get('/api/media/files/a/stream');
    await agent.get('/api/media/files/a/stream');

    for (const [bytesSent] of watch.mock.calls) {
      expect(bytesSent()).toBeGreaterThan(10_000);
      expect(bytesSent()).toBeLessThan(11_000);
    }
  });

  it('ignores HEAD, subtitles and the page', async () => {
    const { block } = blocker();
    const awake = new KeepAwake({ block, log: () => {} });

    await request(app(awake)).head('/api/torrents/abc/files/0/stream');
    await request(app(awake)).get('/api/torrents/abc/files/1/subtitles.vtt');
    await request(app(awake)).get('/api/torrents');
    await request(app(awake)).get('/');

    expect(seen).toEqual([0, 0, 0, 0]);
    expect(block).not.toHaveBeenCalled();
  });
});

describe('caffeinate', () => {
  class FakeChild extends EventEmitter {
    kill = vi.fn();
    unref = vi.fn();
  }

  it('runs caffeinate -i tied to the server and kills it on release', () => {
    const child = new FakeChild();
    const run = vi.fn(() => child as never);
    const block = caffeinate({ pid: 4321, run, warn: () => {} });

    const held = block();

    expect(run).toHaveBeenCalledWith('caffeinate', ['-i', '-w', '4321'], {
      stdio: 'ignore',
    });
    expect(child.unref).toHaveBeenCalled();
    held?.release();
    expect(child.kill).toHaveBeenCalled();
  });

  it('warns once and gives up when caffeinate is missing', () => {
    const child = new FakeChild();
    const run = vi.fn(() => child as never);
    const warn = vi.fn();
    const block = caffeinate({ run, warn });

    block();
    child.emit('error', new Error('spawn caffeinate ENOENT'));

    expect(warn).toHaveBeenCalledWith(
      "can't keep the computer awake: spawn caffeinate ENOENT",
    );
    expect(block()).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
