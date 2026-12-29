import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { IndexerRow, IndexersInfo } from '../../server/indexers.js';
import type { ProwlarrStatus } from '../../server/prowlarr-runner.js';
import type { SettingsInfo } from '../../server/settings-api.js';
import type { Api } from './api.js';
import { formatBytes } from './format.js';
import { Button } from './ui/button.js';
import { el, useUniqueId } from './ui/dom.js';
import { Field } from './ui/field.js';

// While Prowlarr downloads or starts, its state is asked for this often.
export const STATUS_POLL_MS = 2000;
// While Prowlarr runs but its sites couldn't be listed, they are asked for
// again this often, so the list comes back without a reload.
export const SITES_RETRY_MS = 10_000;

export interface SearchSettingsOptions {
  api: Pick<
    Api,
    | 'getSettings'
    | 'saveSettings'
    | 'getProwlarr'
    | 'removeProwlarr'
    | 'getIndexers'
    | 'setIndexer'
    | 'checkIndexers'
  >;
  // Asked before Prowlarr is removed; resolves true to go ahead.
  confirm: (message: string) => Promise<boolean>;
  setTimer?: (callback: () => void, ms: number) => unknown;
}

export interface SearchSettings {
  element: HTMLElement;
  // Asks the server for the settings, Prowlarr's state and the sites.
  load(): Promise<void>;
  // Shown with the settings page; polling stops while hidden.
  setShown(shown: boolean): void;
  // For the gallery and tests: what the server would answer.
  show(view: {
    settings: Pick<SettingsInfo, 'searchOn' | 'archiveOn'>;
    prowlarr: ProwlarrStatus;
    indexers?: IndexersInfo;
    listError?: string;
  }): void;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

// One line on what Prowlarr is doing, or empty while search is off.
export function prowlarrText(
  status: ProwlarrStatus,
  searchOn: boolean,
): string {
  switch (status.state) {
    case 'off':
      return searchOn ? 'Starting Prowlarr…' : '';
    case 'unsupported':
      return 'Prowlarr has no version for this computer, so only the Internet Archive can be searched.';
    case 'installing': {
      const progress = status.progress;
      if (!progress || progress.total <= 0) return 'Downloading Prowlarr…';
      return `Downloading Prowlarr: ${formatBytes(progress.received)} of ${formatBytes(progress.total)}. This takes about a minute.`;
    }
    case 'updating':
      return 'Updating Prowlarr…';
    case 'starting':
      return 'Starting Prowlarr…';
    case 'running':
      return status.version
        ? `Prowlarr ${status.version} is running.`
        : 'Prowlarr is running.';
    case 'failed':
      return `Prowlarr stopped: ${status.error ?? 'something went wrong'}. Turn search off and on to try again.`;
  }
}

// Whether the state will change by itself soon, so it is asked again.
export function settling(status: ProwlarrStatus, searchOn: boolean): boolean {
  if (status.state === 'off') return searchOn;
  return (
    status.state === 'installing' ||
    status.state === 'updating' ||
    status.state === 'starting'
  );
}

// What a site's row says under its name.
export function indexerNote(row: IndexerRow): string {
  if (row.busy) return row.on ? 'Removing…' : 'Testing the site…';
  const { check } = row;
  if (!row.supported) return 'Not supported: the site is behind Cloudflare';
  if (check && !check.ok) {
    return `Didn’t work when tested: ${check.message ?? 'no answer'}`;
  }
  if (row.on && check?.ok) return 'Answered when tested';
  return '';
}

// Case- and accent-blind match on the name and description.
export function matchesFilter(row: IndexerRow, filter: string): boolean {
  const fold = (text: string) =>
    text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = fold(filter).split(/\s+/).filter(Boolean);
  const text = fold(`${row.title} ${row.name} ${row.description}`);
  return words.every((word) => text.includes(word));
}

interface State {
  loaded: boolean;
  searchOn: boolean;
  archiveOn: boolean;
  prowlarr: ProwlarrStatus;
  indexers: IndexersInfo | null;
  // Sites being ticked or unticked from this page.
  busy: ReadonlySet<string>;
  filter: string;
  saving: boolean;
  checking: boolean;
  removing: boolean;
  error: string;
  sitesError: string;
  // Why the sites couldn't be listed; shown outside the hidden list.
  listError: string;
  // The Choose sites dialog is open (step 6.8).
  picking: boolean;
}

interface ViewProps extends State {
  onSearchOn(on: boolean): void;
  onArchiveOn(on: boolean): void;
  onIndexer(row: IndexerRow, on: boolean): void;
  onFilter(text: string): void;
  onPick(open: boolean): void;
  onCheck(): void;
  onRemove(): void;
}

function IndexerItem({
  row,
  busy,
  onChange,
}: {
  row: IndexerRow;
  busy: boolean;
  onChange(on: boolean): void;
}) {
  const shown = { ...row, busy: row.busy || busy };
  const note = indexerNote(shown);
  return (
    <li class="search-settings__site" data-supported={String(row.supported)}>
      <label class="settings__switch">
        <input
          type="checkbox"
          name={`indexer-${row.name}`}
          checked={row.on}
          disabled={shown.busy}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
        <span>
          {row.title}
          {row.language && (
            <span class="search-settings__language"> {row.language}</span>
          )}
        </span>
      </label>
      {note && <p class="search-settings__note">{note}</p>}
    </li>
  );
}

// Step 6.8: every site Prowlarr offers, in a dialog that fills a phone's
// screen and is a pop-up on a computer, so Settings itself lists only the
// ticked ones. A tick is saved and tested at once, as before; Done closes.
function SitePicker(
  props: ViewProps & { sites: readonly IndexerRow[]; ticked: number },
) {
  const titleId = useUniqueId('site-picker-title');
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    // Done, not the filter box, so a phone's keyboard doesn't pop up.
    done.current?.focus();
  }, []);
  const close = () => {
    if (dialog.current?.open) dialog.current.close();
  };
  const shownSites = props.sites.filter((row) =>
    matchesFilter(row, props.filter),
  );
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop; Escape closes it from the keyboard.
    <dialog
      ref={dialog}
      class="site-picker"
      aria-labelledby={titleId}
      // Escape closes the dialog without going through close().
      onClose={() => props.onPick(false)}
      // The content fills the dialog, so a click on the dialog itself is a
      // click on the backdrop around it.
      onClick={(event) => {
        if (event.target === dialog.current) close();
      }}
    >
      <div class="site-picker__content">
        <div class="site-picker__header">
          <h2 id={titleId}>
            Choose sites{' '}
            <span class="site-picker__count">{props.ticked} ticked</span>
          </h2>
          <Button ref={done} variant="primary" onClick={close}>
            Done
          </Button>
        </div>
        <p class="settings__usage">
          Prowlarr tests a site when you tick it. Sites that need a login, or
          are behind Cloudflare, can’t be used yet.
        </p>
        <Field
          label="Find a site"
          type="search"
          name="indexerFilter"
          autocomplete="off"
          spellcheck={false}
          placeholder="For example torrents"
          value={props.filter}
          onInput={(event) => props.onFilter(event.currentTarget.value)}
        />
        <p class="field__error" role="alert" hidden={!props.sitesError}>
          {props.sitesError}
        </p>
        <ul class="search-settings__list">
          {shownSites.map((row) => (
            <IndexerItem
              key={row.name}
              row={row}
              busy={props.busy.has(row.name)}
              onChange={(on) => props.onIndexer(row, on)}
            />
          ))}
        </ul>
        <p class="settings__usage" hidden={shownSites.length > 0}>
          No site matches.
        </p>
      </div>
    </dialog>
  );
}

function View(props: ViewProps) {
  const { prowlarr, indexers } = props;
  const status = prowlarrText(prowlarr, props.searchOn);
  const sites = indexers?.available ? indexers.indexers : [];
  const ticked = sites.filter((row) => row.on);
  return (
    <>
      <h2 id="search-settings-heading">Search</h2>
      <label class="settings__switch">
        <input
          type="checkbox"
          name="searchOn"
          checked={props.searchOn}
          disabled={props.saving || props.removing}
          onChange={(event) => props.onSearchOn(event.currentTarget.checked)}
        />
        Search torrent sites (runs Prowlarr)
      </label>
      <p class="settings__usage" hidden={props.searchOn}>
        The first time, stream downloads Prowlarr (about 100 MB) and runs it out
        of sight on this computer. Then tick the sites to search.
      </p>
      <p
        class="settings__usage"
        role="status"
        data-reached={String(prowlarr.state === 'failed')}
        hidden={!status}
      >
        {status}
      </p>
      <label class="settings__switch">
        <input
          type="checkbox"
          name="archiveOn"
          checked={props.archiveOn}
          disabled={props.saving}
          onChange={(event) => props.onArchiveOn(event.currentTarget.checked)}
        />
        Search the Internet Archive
      </label>
      <p class="settings__usage">
        Old films and TV that are free to share. Works without Prowlarr.
      </p>
      <p class="field__error" role="alert" hidden={!props.error}>
        {props.error}
      </p>
      <p
        class="field__error"
        role="alert"
        hidden={!props.searchOn || !props.listError || !!indexers?.available}
      >
        {props.listError}
      </p>
      <div
        class="settings search-settings__sites"
        hidden={!props.searchOn || !indexers?.available}
      >
        <h3>Sites to search</h3>
        <p class="settings__usage">
          {ticked.length === 0
            ? 'None ticked yet, so only the Internet Archive is searched.'
            : `${ticked.length} ticked.`}
        </p>
        <ul class="search-settings__list" hidden={ticked.length === 0}>
          {ticked.map((row) => (
            <IndexerItem
              key={row.name}
              row={row}
              busy={props.busy.has(row.name)}
              onChange={(on) => props.onIndexer(row, on)}
            />
          ))}
        </ul>
        <div class="search-settings__actions">
          <Button
            variant={ticked.length === 0 ? 'primary' : 'secondary'}
            aria-haspopup="dialog"
            onClick={() => props.onPick(true)}
          >
            Choose sites
          </Button>
          {ticked.length > 0 && (
            <Button disabled={props.checking} onClick={props.onCheck}>
              {props.checking ? 'Testing…' : 'Test ticked sites again'}
            </Button>
          )}
        </div>
        <p class="field__error" role="alert" hidden={!props.sitesError}>
          {props.sitesError}
        </p>
      </div>
      {props.picking && props.searchOn && indexers?.available && (
        <SitePicker {...props} sites={sites} ticked={ticked.length} />
      )}
      <div
        class="settings search-settings__remove"
        hidden={prowlarr.version === null}
      >
        <h3>Remove Prowlarr</h3>
        <p class="settings__usage">
          Turns search off and deletes Prowlarr and the sites you ticked, about
          230 MB in the downloads folder. The Internet Archive keeps working.
        </p>
        <div class="search-settings__actions">
          <Button
            variant="danger"
            disabled={props.removing}
            onClick={props.onRemove}
          >
            {props.removing ? 'Removing…' : 'Remove Prowlarr'}
          </Button>
        </div>
      </div>
    </>
  );
}

const OFF: ProwlarrStatus = {
  state: 'off',
  version: null,
  progress: null,
  error: null,
};

// Step 6.4 (Decisions #44, #48): search on or off, the Internet Archive on
// or off, the sites Prowlarr searches, and removing Prowlarr. First on the
// settings page, which the Search page links to while search is off.
export function searchSettings({
  api,
  confirm,
  setTimer = (callback, ms) => setTimeout(callback, ms),
}: SearchSettingsOptions): SearchSettings {
  const element = el('section', {
    className: 'settings search-settings',
    attrs: { 'aria-labelledby': 'search-settings-heading' },
  });
  const state: State = {
    loaded: false,
    searchOn: false,
    archiveOn: true,
    prowlarr: OFF,
    indexers: null,
    busy: new Set(),
    filter: '',
    saving: false,
    checking: false,
    removing: false,
    error: '',
    sitesError: '',
    listError: '',
    picking: false,
  };
  let shown = true;
  let polling = false;

  function draw(): void {
    element.hidden = !(state.loaded && shown);
    render(
      <View
        {...state}
        onSearchOn={(on) => void saveSetting({ searchOn: on })}
        onArchiveOn={(on) => void saveSetting({ archiveOn: on })}
        onIndexer={(row, on) => void setIndexer(row, on)}
        onFilter={(filter) => set({ filter })}
        // The filter starts empty each time the list opens.
        onPick={(picking) =>
          set(picking ? { picking, filter: '' } : { picking })
        }
        onCheck={() => void checkAll()}
        onRemove={() => void remove()}
      />,
      element,
    );
  }

  function set(changes: Partial<State>): void {
    Object.assign(state, changes);
    draw();
  }

  async function loadIndexers(): Promise<void> {
    try {
      set({ indexers: await api.getIndexers(), listError: '' });
    } catch (err) {
      set({
        listError: `Couldn’t list the sites: ${errorMessage(err, 'something went wrong')}. Trying again…`,
      });
    }
  }

  // Prowlarr's state, and the sites once it is running.
  async function loadStatus(): Promise<void> {
    const prowlarr = await api.getProwlarr();
    const wasRunning = state.prowlarr.state === 'running';
    set({ prowlarr });
    if (
      prowlarr.state === 'running' &&
      (!wasRunning || !state.indexers?.available)
    ) {
      await loadIndexers();
    }
    if (prowlarr.state !== 'running' && state.indexers?.available) {
      set({ indexers: null, picking: false });
    }
    poll();
  }

  // Running, but the sites couldn't be listed (e.g. Prowlarr refused the
  // key): ask again, as nothing else would until a reload.
  function sitesMissing(): boolean {
    return (
      state.searchOn &&
      state.prowlarr.state === 'running' &&
      !state.indexers?.available
    );
  }

  function poll(): void {
    if (polling || !shown) return;
    const ms = settling(state.prowlarr, state.searchOn)
      ? STATUS_POLL_MS
      : sitesMissing()
        ? SITES_RETRY_MS
        : null;
    if (ms === null) return;
    polling = true;
    setTimer(() => {
      polling = false;
      if (shown) void loadStatus().catch(() => poll());
    }, ms);
  }

  async function load(): Promise<void> {
    try {
      const settings = await api.getSettings();
      set({
        loaded: true,
        searchOn: settings.searchOn,
        archiveOn: settings.archiveOn,
      });
      await loadStatus();
    } catch {
      // The status banner already says when the server is down.
      draw();
    }
  }

  async function saveSetting(
    change: { searchOn: boolean } | { archiveOn: boolean },
  ): Promise<void> {
    set({ saving: true, error: '', ...change });
    try {
      const settings = await api.saveSettings(change);
      set({ searchOn: settings.searchOn, archiveOn: settings.archiveOn });
      await loadStatus();
    } catch (err) {
      const back =
        'searchOn' in change
          ? { searchOn: !change.searchOn }
          : { archiveOn: !change.archiveOn };
      set({ ...back, error: errorMessage(err, 'Couldn’t save') });
    } finally {
      set({ saving: false });
    }
  }

  function replaceRow(row: IndexerRow): void {
    if (!state.indexers) return;
    set({
      indexers: {
        ...state.indexers,
        indexers: state.indexers.indexers.map((item) =>
          item.name === row.name ? row : item,
        ),
      },
    });
  }

  function busy(name: string, on: boolean): ReadonlySet<string> {
    const next = new Set(state.busy);
    if (on) next.add(name);
    else next.delete(name);
    return next;
  }

  async function setIndexer(row: IndexerRow, on: boolean): Promise<void> {
    set({ busy: busy(row.name, true), sitesError: '' });
    try {
      replaceRow(await api.setIndexer(row.name, on));
    } catch (err) {
      set({
        sitesError: `Couldn’t change ${row.title}: ${errorMessage(err, 'something went wrong')}`,
      });
    } finally {
      set({ busy: busy(row.name, false) });
    }
  }

  async function checkAll(): Promise<void> {
    set({ checking: true, sitesError: '' });
    try {
      set({ indexers: await api.checkIndexers() });
    } catch (err) {
      set({
        sitesError: `Couldn’t test the sites: ${errorMessage(err, 'something went wrong')}`,
      });
    } finally {
      set({ checking: false });
    }
  }

  async function remove(): Promise<void> {
    const ok = await confirm(
      'Remove Prowlarr? Search turns off, and Prowlarr and the sites you ticked are deleted. Turning search on again downloads it again.',
    );
    if (!ok) return;
    set({ removing: true, error: '' });
    try {
      const prowlarr = await api.removeProwlarr();
      set({ prowlarr, searchOn: false, indexers: null, picking: false });
    } catch (err) {
      set({
        error: `Couldn’t remove Prowlarr: ${errorMessage(err, 'something went wrong')}`,
      });
    } finally {
      set({ removing: false });
    }
  }

  draw();
  return {
    element,
    load,
    setShown(value) {
      shown = value;
      // A modal left open on a hidden page would leave the page inert.
      if (!shown) state.picking = false;
      draw();
      if (shown) poll();
    },
    show({ settings, prowlarr, indexers, listError = '' }) {
      set({
        listError,
        loaded: true,
        searchOn: settings.searchOn,
        archiveOn: settings.archiveOn,
        prowlarr,
        indexers: indexers ?? null,
      });
    },
  };
}
