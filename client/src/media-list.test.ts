import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaVideo } from '../../server/media-folder.js';
import { mediaList } from './media-list.js';

const VIDEO: MediaVideo = {
  id: '0123456789abcdef',
  name: 'Show.S01E02.mkv',
  path: 'Show/Show.S01E02.mkv',
  length: 2_000_000,
  media: 'video-may-not-play',
  sample: false,
  episode: null,
  title: 'Show S01E02',
  subtitles: [{ id: 'fedcba9876543210', language: 'en' }],
  roku: ['HEVC video'],
  next: null,
};

afterEach(() => {
  document.body.replaceChildren();
});

describe('mediaList', () => {
  it('stays hidden when the server has no media folder', async () => {
    const list = mediaList({
      api: {
        getMediaFolder: vi.fn().mockResolvedValue({ on: false, videos: [] }),
      },
    });
    await list.load();
    expect(list.element.hidden).toBe(true);
  });

  it('lists each video with its tags and a Play link', async () => {
    const list = mediaList({
      api: {
        getMediaFolder: vi
          .fn()
          .mockResolvedValue({ on: true, videos: [VIDEO] }),
      },
    });
    document.body.append(list.element);
    await list.load();

    expect(list.element.hidden).toBe(false);
    const item = list.element.querySelector('li') as HTMLElement;
    expect(item.textContent).toContain('Show/Show.S01E02.mkv');
    expect(item.textContent).toContain('May not play');
    expect(item.textContent).toContain('Not for Roku (HEVC video)');
    expect(item.textContent).toContain('Subtitles');
    expect(item.querySelector('a')?.getAttribute('href')).toBe(
      '#play/media/0123456789abcdef',
    );
    expect(
      (list.element.querySelector('.torrent-list__empty') as HTMLElement)
        .hidden,
    ).toBe(true);
  });

  it('says so when the folder has no videos', async () => {
    const list = mediaList({
      api: {
        getMediaFolder: vi.fn().mockResolvedValue({ on: true, videos: [] }),
      },
    });
    await list.load();
    expect(list.element.hidden).toBe(false);
    expect(list.element.textContent).toContain(
      'No videos in your media folder',
    );
  });

  it('keeps the list when the request fails', async () => {
    const getMediaFolder = vi
      .fn()
      .mockResolvedValueOnce({ on: true, videos: [VIDEO] })
      .mockRejectedValueOnce(new Error('down'));
    const list = mediaList({ api: { getMediaFolder } });
    await list.load();
    await list.load();
    expect(list.element.querySelectorAll('li')).toHaveLength(1);
  });
});
