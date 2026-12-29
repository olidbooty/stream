import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IndexerRow, IndexersInfo } from '../../server/indexers.js';
import type { ProwlarrStatus } from '../../server/prowlarr-runner.js';
import type { SettingsInfo } from '../../server/settings-api.js';
import { ApiError } from './api.js';
import {
  indexerNote,
  matchesFilter,
  prowlarrText,
  SITES_RETRY_MS,
  STATUS_POLL_MS,
  searchSettings,
  settling,
} from './search-settings.js';

// jsdom has no showModal() or close(); stand in for the browser's.
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});

afterEach(() => {
  document.body.replaceChildren();
});

const SETTINGS: SettingsInfo = {
  diskLimitOn: false,
  diskLimit: null,
  dlnaOn: true,
  searchOn: false,
  archiveOn: true,
  postersOn: true,
  diskUsed: 0,
  diskLimitReached: false,
};
const OFF: ProwlarrStatus = {
  state: 'off',
  version: null,
  progress: null,
  error: null,
};
const RUNNING: ProwlarrStatus = { ...OFF, state: 'running', version: '3.2.1' };

function row(overrides: Partial<IndexerRow> = {}): IndexerRow {
  return {
    name: 'knaben',
    title: 'Knaben',
    description: 'A public meta search',
    language: 'en-US',
    on: false,
    busy: false,
    supported: true,
    check: null,
    ...overrides,
  };
}

const SITES: IndexersInfo = {
  available: true,
  reason: '',
  indexers: [
    row({ name: 'torrentscsv', title: 'TorrentsCSV', on: true }),
    row(),
    row({ name: 'rutracker-ru', title: 'RuTracker.RU', language: 'ru-RU' }),
  ],
};

const flush = () => new Promise((resolve) => setTimeout(resolve));

function setUp({
  settings = SETTINGS,
  prowlarr = OFF,
  indexers = SITES,
  confirm = vi.fn(async () => true),
}: {
  settings?: SettingsInfo;
  prowlarr?: ProwlarrStatus;
  indexers?: IndexersInfo;
  confirm?: (message: string) => Promise<boolean>;
} = {}) {
  let current = { ...settings };
  let status = prowlarr;
  const timers: (() => void)[] = [];
  const api = {
    getSettings: vi.fn(async () => current),
    saveSettings: vi.fn(async (change: Partial<SettingsInfo>) => {
      current = { ...current, ...change };
      return current;
    }),
    getProwlarr: vi.fn(async () => status),
    removeProwlarr: vi.fn(async () => {
      status = OFF;
      current = { ...current, searchOn: false };
      return status;
    }),
    getIndexers: vi.fn(async () => indexers),
    setIndexer: vi.fn(async (name: string, on: boolean) => ({
      ...(indexers.indexers.find((item) => item.name === name) ?? row()),
      on,
    })),
    checkIndexers: vi.fn(async () => indexers),
  };
  const panel = searchSettings({
    api,
    confirm,
    setTimer: (callback) => {
      timers.push(callback);
    },
  });
  document.body.append(panel.element);
  const input = (name: string) =>
    panel.element.querySelector(`input[name="${name}"]`) as HTMLInputElement;
  const button = (label: string) =>
    [...panel.element.querySelectorAll('button')].find(
      (item) => item.textContent === label,
    ) as HTMLButtonElement;
  // The names of the sites listed, in the Choose sites dialog when it is
  // open, otherwise the ticked ones in Settings.
  const sites = () =>
    [
      ...(
        panel.element.querySelector('.site-picker') ?? panel.element
      ).querySelectorAll('.search-settings__site'),
    ].map((item) => item.textContent);
  return {
    panel,
    api,
    input,
    button,
    sites,
    timers,
    setStatus: (next: ProwlarrStatus) => {
      status = next;
    },
  };
}

describe('prowlarrText', () => {
  it('says what Prowlarr is doing in a line', () => {
    expect(prowlarrText(OFF, false)).toBe('');
    expect(prowlarrText(OFF, true)).toBe('Starting Prowlarr…');
    expect(
      prowlarrText(
        {
          ...OFF,
          state: 'installing',
          progress: { received: 45_000_000, total: 98_000_000 },
        },
        true,
      ),
    ).toBe('Downloading Prowlarr: 45 MB of 98 MB. This takes about a minute.');
    expect(prowlarrText(RUNNING, true)).toBe('Prowlarr 3.2.1 is running.');
    expect(
      prowlarrText({ ...OFF, state: 'failed', error: 'port in use' }, true),
    ).toBe(
      'Prowlarr stopped: port in use. Turn search off and on to try again.',
    );
  });

  it('asks again only while the state is about to change', () => {
    expect(settling(OFF, false)).toBe(false);
    expect(settling(OFF, true)).toBe(true);
    expect(settling({ ...OFF, state: 'installing' }, true)).toBe(true);
    expect(settling(RUNNING, true)).toBe(false);
    expect(settling({ ...OFF, state: 'failed' }, true)).toBe(false);
  });
});

describe('indexerNote and matchesFilter', () => {
  it('says how a site did when tested', () => {
    const at = '2026-12-28T22:00:00Z';
    expect(indexerNote(row())).toBe('');
    expect(indexerNote(row({ busy: true }))).toBe('Testing the site…');
    expect(
      indexerNote(row({ on: true, check: { ok: true, message: null, at } })),
    ).toBe('Answered when tested');
    expect(
      indexerNote(
        row({ supported: false, check: { ok: false, message: 'cf', at } }),
      ),
    ).toBe('Not supported: the site is behind Cloudflare');
    expect(
      indexerNote(row({ check: { ok: false, message: 'Timed out', at } })),
    ).toBe('Didn’t work when tested: Timed out');
  });

  it('finds a site by any words of its name or description', () => {
    expect(matchesFilter(row(), '')).toBe(true);
    expect(matchesFilter(row(), 'KNA')).toBe(true);
    expect(matchesFilter(row(), 'meta public')).toBe(true);
    expect(matchesFilter(row(), 'csv')).toBe(false);
  });
});

describe('searchSettings', () => {
  it('shows search off with the Internet Archive on, and no sites', async () => {
    const { panel, input, api } = setUp();
    await panel.load();
    expect(panel.element.hidden).toBe(false);
    expect(input('searchOn').checked).toBe(false);
    expect(input('archiveOn').checked).toBe(true);
    expect(panel.element.textContent).toContain('about 100 MB');
    expect(api.getIndexers).not.toHaveBeenCalled();
    expect(
      (panel.element.querySelector('.search-settings__sites') as HTMLElement)
        .hidden,
    ).toBe(true);
  });

  it('turns search on, follows the download and lists the sites once running', async () => {
    const { panel, input, api, timers, setStatus, sites } = setUp();
    await panel.load();
    setStatus({
      ...OFF,
      state: 'installing',
      progress: { received: 1_000_000, total: 98_000_000 },
    });
    input('searchOn').click();
    await flush();
    expect(api.saveSettings).toHaveBeenCalledWith({ searchOn: true });
    expect(panel.element.textContent).toContain('Downloading Prowlarr');
    expect(timers).toHaveLength(1);

    setStatus(RUNNING);
    timers.shift()?.();
    await flush();
    await flush();
    expect(panel.element.textContent).toContain('Prowlarr 3.2.1 is running.');
    expect(sites()).toEqual(['TorrentsCSV en-US']);
    expect(panel.element.textContent).toContain('1 ticked.');
    expect(timers).toHaveLength(0);
  });

  it('says why the sites couldn’t be listed and asks again until they are (step 6.6)', async () => {
    const { panel, api, timers, sites } = setUp({
      settings: { ...SETTINGS, searchOn: true },
      prowlarr: RUNNING,
    });
    api.getIndexers.mockRejectedValueOnce(
      new ApiError(502, 'Prowlarr refused the API key'),
    );
    await panel.load();
    const alert = [
      ...panel.element.querySelectorAll<HTMLElement>('[role="alert"]'),
    ].find((item) => item.textContent?.includes('list the sites'));
    expect(alert?.textContent).toBe(
      'Couldn’t list the sites: Prowlarr refused the API key. Trying again…',
    );
    expect(alert?.hidden).toBe(false);
    expect(
      (panel.element.querySelector('.search-settings__sites') as HTMLElement)
        .hidden,
    ).toBe(true);
    expect(timers).toHaveLength(1);

    timers.shift()?.();
    await flush();
    await flush();
    expect(alert?.hidden).toBe(true);
    expect(sites()).toEqual(['TorrentsCSV en-US']);
    expect(timers).toHaveLength(0);
    expect(SITES_RETRY_MS).toBe(10_000);
  });

  it('lists only the ticked sites, and every site under Choose sites (step 6.8)', async () => {
    const { panel, input, button, sites } = setUp({
      settings: { ...SETTINGS, searchOn: true },
      prowlarr: RUNNING,
    });
    await panel.load();
    expect(sites()).toEqual(['TorrentsCSV en-US']);
    expect(panel.element.querySelector('.site-picker')).toBeNull();

    button('Choose sites').click();
    const dialog = panel.element.querySelector(
      '.site-picker',
    ) as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(button('Done'));
    expect(sites()).toEqual([
      'TorrentsCSV en-US',
      'Knaben en-US',
      'RuTracker.RU ru-RU',
    ]);
    expect(dialog.textContent).toContain('1 ticked');

    // Done, Escape (close without Done) and the backdrop all close it.
    button('Done').click();
    expect(panel.element.querySelector('.site-picker')).toBeNull();
    button('Choose sites').click();
    (panel.element.querySelector('.site-picker') as HTMLDialogElement).close();
    expect(panel.element.querySelector('.site-picker')).toBeNull();
    button('Choose sites').click();
    (panel.element.querySelector('.site-picker') as HTMLElement).click();
    expect(panel.element.querySelector('.site-picker')).toBeNull();

    // A ticked site can be unticked from Settings itself.
    input('indexer-torrentscsv').click();
    await flush();
    expect(sites()).toEqual([]);
    expect(panel.element.textContent).toContain('None ticked yet');
    expect(button('Test ticked sites again')).toBeUndefined();
  });

  it('ticks a site and shows what Prowlarr found', async () => {
    const { panel, input, api, button, sites } = setUp({
      settings: { ...SETTINGS, searchOn: true },
      prowlarr: RUNNING,
    });
    await panel.load();
    button('Choose sites').click();
    api.setIndexer.mockResolvedValueOnce(
      row({
        supported: false,
        check: { ok: false, message: 'blocked by CloudFlare', at: '' },
      }),
    );
    input('indexer-knaben').click();
    expect(input('indexer-knaben').disabled).toBe(true);
    await flush();
    expect(api.setIndexer).toHaveBeenCalledWith('knaben', true);
    expect(input('indexer-knaben').checked).toBe(false);
    expect(panel.element.textContent).toContain(
      'Not supported: the site is behind Cloudflare',
    );

    input('indexer-rutracker-ru').click();
    await flush();
    button('Done').click();
    expect(sites()).toEqual(['TorrentsCSV en-US', 'RuTracker.RU ru-RU']);
    expect(panel.element.textContent).toContain('2 ticked.');
  });

  it('filters the sites as you type, afresh each time the list opens', async () => {
    const { panel, input, button, sites } = setUp({
      settings: { ...SETTINGS, searchOn: true },
      prowlarr: RUNNING,
    });
    await panel.load();
    expect(input('indexerFilter')).toBeNull();
    button('Choose sites').click();
    const filter = input('indexerFilter');
    filter.value = 'rutr';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(sites()).toEqual(['RuTracker.RU ru-RU']);
    filter.value = 'zzz';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    expect(panel.element.textContent).toContain('No site matches.');
    button('Done').click();
    button('Choose sites').click();
    expect(input('indexerFilter').value).toBe('');
    expect(sites()).toHaveLength(3);
  });

  it('closes the list when the page is hidden or Prowlarr stops', async () => {
    const { panel, button, setStatus, timers } = setUp({
      settings: { ...SETTINGS, searchOn: true },
      prowlarr: RUNNING,
    });
    await panel.load();
    button('Choose sites').click();
    panel.setShown(false);
    expect(panel.element.querySelector('.site-picker')).toBeNull();

    panel.setShown(true);
    button('Choose sites').click();
    setStatus({ ...RUNNING, state: 'starting' });
    await panel.load();
    expect(panel.element.querySelector('.site-picker')).toBeNull();
    expect(timers.length).toBeGreaterThan(0);
  });

  it('turns the Internet Archive off, and puts the switch back if saving fails', async () => {
    const { panel, input, api } = setUp();
    await panel.load();
    input('archiveOn').click();
    await flush();
    expect(api.saveSettings).toHaveBeenCalledWith({ archiveOn: false });
    expect(input('archiveOn').checked).toBe(false);

    api.saveSettings.mockRejectedValueOnce(new ApiError(500, 'Disk full'));
    input('archiveOn').click();
    await flush();
    expect(input('archiveOn').checked).toBe(false);
    expect(panel.element.textContent).toContain('Disk full');
  });

  it('removes Prowlarr only after asking', async () => {
    const confirm = vi.fn(async () => false);
    const { panel, api } = setUp({
      settings: { ...SETTINGS, searchOn: true },
      prowlarr: RUNNING,
      confirm,
    });
    await panel.load();
    const button = [...panel.element.querySelectorAll('button')].find(
      (item) => item.textContent === 'Remove Prowlarr',
    ) as HTMLButtonElement;
    button.click();
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.removeProwlarr).not.toHaveBeenCalled();

    confirm.mockResolvedValueOnce(true);
    button.click();
    await flush();
    await flush();
    expect(api.removeProwlarr).toHaveBeenCalledTimes(1);
    expect(
      (
        panel.element.querySelector(
          'input[name="searchOn"]',
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
    const hidden = (selector: string) =>
      (panel.element.querySelector(selector) as HTMLElement).hidden;
    expect(hidden('.search-settings__sites')).toBe(true);
    expect(hidden('.search-settings__remove')).toBe(true);
  });

  it('stops asking while the settings page is hidden', async () => {
    const { panel, timers, setStatus, input } = setUp();
    await panel.load();
    setStatus({ ...OFF, state: 'starting' });
    input('searchOn').click();
    await flush();
    expect(timers).toHaveLength(1);
    panel.setShown(false);
    timers.shift()?.();
    await flush();
    expect(timers).toHaveLength(0);
    expect(STATUS_POLL_MS).toBe(2000);
  });
});
