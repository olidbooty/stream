import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PostersStatus } from '../../server/posters.js';
import type { SettingsInfo } from '../../server/settings-api.js';
import { type Api, ApiError } from './api.js';
import { keyText, posterSettings } from './poster-settings.js';

afterEach(() => {
  document.body.replaceChildren();
});

const CREDIT =
  'This product uses the TMDB API but is not endorsed or certified by TMDB.';
const NO_KEY: PostersStatus = { on: true, key: null, credit: CREDIT };
const SAVED: PostersStatus = { ...NO_KEY, key: 'saved' };

function setUp(status: PostersStatus = NO_KEY) {
  const api = {
    getPosters: vi.fn<Api['getPosters']>(async () => status),
    savePosterKey: vi.fn<Api['savePosterKey']>(async () => SAVED),
    removePosterKey: vi.fn<Api['removePosterKey']>(async () => NO_KEY),
    saveSettings: vi.fn<Api['saveSettings']>(
      async (change) => ({ postersOn: change.postersOn }) as SettingsInfo,
    ),
  };
  const panel = posterSettings({ api });
  document.body.append(panel.element);
  const element = panel.element;
  const input = (name: string) =>
    element.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  const button = (text: string) =>
    Array.from(element.querySelectorAll('button')).find(
      (b) => b.textContent === text,
    );
  return { panel, api, element, input, button };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('posterSettings', () => {
  it('stays hidden until the server answers', async () => {
    const { panel, element } = setUp();
    expect(element.hidden).toBe(true);
    await panel.load();
    expect(element.hidden).toBe(false);
    expect(element.textContent).toContain(CREDIT);
  });

  it('saves a key and never shows it again', async () => {
    const { panel, api, element, input } = setUp();
    await panel.load();
    const key = input('tmdbKey');
    expect(key?.type).toBe('password');
    key!.value = ' eyJ.token ';
    key!.dispatchEvent(new Event('input', { bubbles: true }));
    element.querySelector('form')!.requestSubmit();
    await flush();
    expect(api.savePosterKey).toHaveBeenCalledWith('eyJ.token');
    expect(input('tmdbKey')).toBeNull();
    expect(element.textContent).toContain(keyText(SAVED));
    expect(element.textContent).not.toContain('eyJ.token');
  });

  it("shows TMDB's refusal and keeps the box", async () => {
    const { panel, api, element, input } = setUp();
    api.savePosterKey.mockRejectedValueOnce(
      new ApiError(400, 'TMDB didn’t accept this key'),
    );
    await panel.load();
    input('tmdbKey')!.value = 'wrong-key-wrong-key';
    input('tmdbKey')!.dispatchEvent(new Event('input', { bubbles: true }));
    element.querySelector('form')!.requestSubmit();
    await flush();
    expect(element.querySelector('.field__error')?.textContent).toBe(
      'TMDB didn’t accept this key',
    );
    expect(input('tmdbKey')).not.toBeNull();
  });

  it('removes a saved key', async () => {
    const { panel, api, button, input } = setUp(SAVED);
    await panel.load();
    button('Remove key')!.click();
    await flush();
    expect(api.removePosterKey).toHaveBeenCalled();
    expect(input('tmdbKey')).not.toBeNull();
  });

  it('turns posters off and on', async () => {
    const { panel, api, input } = setUp();
    await panel.load();
    input('postersOn')!.click();
    await flush();
    expect(api.saveSettings).toHaveBeenCalledWith({ postersOn: false });
    expect(input('postersOn')!.checked).toBe(false);
  });

  it('says where a key from TMDB_KEY came from, with no Remove', async () => {
    const { panel, button, element } = setUp({ ...NO_KEY, key: 'env' });
    await panel.load();
    expect(element.textContent).toContain('TMDB_KEY');
    expect(button('Remove key')).toBeUndefined();
  });
});
