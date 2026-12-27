import { createRef, type Ref, render } from 'preact';
import type { Leftover, LeftoversInfo } from '../../server/leftovers.js';
import type { SettingsInfo } from '../../server/settings-api.js';
import type { TorrentSummary } from '../../server/torrents-api.js';
import type { Api } from './api.js';
import { formatBytes } from './format.js';
import { Button } from './ui/button.js';
import { el } from './ui/dom.js';
import { Field } from './ui/field.js';

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

// Decimal, like formatBytes and the server's DISK_LIMIT_GB.
const GB = 1_000_000_000;

// Usage is fetched again at most this often as the torrent list updates.
export const USAGE_REFRESH_MS = 5000;

export interface SettingsPanelOptions {
  api: Pick<
    Api,
    'getSettings' | 'saveSettings' | 'getLeftovers' | 'deleteLeftover'
  >;
  // Asked before a leftover is deleted; resolves true to go ahead.
  confirm: (message: string) => Promise<boolean>;
  now?: () => number;
}

export interface SettingsPanel {
  element: HTMLElement;
  // Shows the server's settings and usage; the input is only overwritten
  // while the user isn't editing it.
  update(info: SettingsInfo): void;
  // Lists the leftover files, or hides the list when there are none.
  updateLeftovers(info: LeftoversInfo): void;
  // Asks the server for them; hidden if it can't answer.
  load(): Promise<void>;
  // Loads again if the last load is older than USAGE_REFRESH_MS, e.g. on
  // every torrent list update.
  refresh(): void;
  // Shown with the torrent list.
  setShown(shown: boolean): void;
}

// What the list page shows while the limit holds downloads back, since the
// usage itself is on the settings page; null when nothing is held back.
export function diskFullMessage(
  torrents: readonly Pick<TorrentSummary, 'state'>[],
): string | null {
  return torrents.some((torrent) => torrent.state === 'diskFull')
    ? 'Downloads are paused because the disk limit is reached. Remove a torrent, or raise the limit in Settings.'
    : null;
}

// The limit typed in gigabytes: empty for none. Returns undefined when it
// isn't a number above 0.
export function parseLimit(text: string): number | null | undefined {
  const value = text.trim().replace(',', '.');
  if (value === '') return null;
  const gb = Number(value);
  if (!Number.isFinite(gb) || gb <= 0) return undefined;
  return Math.max(1, Math.round(gb * GB));
}

// "12.5", with no trailing zeros, so a saved limit reads as it was typed.
export function limitText(diskLimit: number | null): string {
  return diskLimit === null ? '' : String(Number((diskLimit / GB).toFixed(3)));
}

export function usageText({
  diskLimitOn,
  diskLimit,
  diskUsed,
  diskLimitReached,
}: SettingsInfo): string {
  if (!diskLimitOn || diskLimit === null)
    return `Torrents use ${formatBytes(diskUsed)}. No limit.`;
  const usage = `Torrents use ${formatBytes(diskUsed)} of ${formatBytes(diskLimit)}.`;
  return diskLimitReached
    ? `${usage} The limit is reached, so downloads are paused and new torrents are refused. Remove a torrent or raise the limit.`
    : usage;
}

interface PanelState {
  usage: string;
  reached: boolean;
  // What the form shows: the server's values until the user edits them.
  limitOn: boolean;
  limitText: string;
  error: string | null;
  saved: string;
  saving: boolean;
  leftovers: LeftoversInfo;
  // Leftovers being deleted, whose Delete is disabled meanwhile.
  deleting: ReadonlySet<string>;
  leftoverError: string;
}

interface PanelViewProps extends PanelState {
  limitOnRef: Ref<HTMLInputElement>;
  limitRef: Ref<HTMLInputElement>;
  onLimitOn(on: boolean): void;
  onLimitText(text: string): void;
  onSave(): void;
  onDelete(leftover: Leftover): void;
}

function LeftoverRow({
  leftover: { name, folder, bytes },
  deleting,
  onDelete,
}: {
  leftover: Leftover;
  deleting: boolean;
  onDelete(): void;
}) {
  return (
    <li class="settings__leftover">
      <span class="settings__leftover-name">{folder ? `${name}/` : name}</span>
      <span class="settings__usage">{formatBytes(bytes)}</span>
      <Button
        variant="danger"
        aria-label={`Delete ${name}`}
        disabled={deleting}
        onClick={onDelete}
      >
        Delete
      </Button>
    </li>
  );
}

function PanelView(props: PanelViewProps) {
  const { leftovers } = props;
  return (
    <>
      <h2 id="settings-heading">Disk space</h2>
      <p class="settings__usage" data-reached={String(props.reached)}>
        {props.usage}
      </p>
      <form
        class="add-torrent__form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          props.onSave();
        }}
      >
        {/* On or off, kept apart from the number so it comes back when
            turned on. */}
        <label class="settings__switch">
          <input
            type="checkbox"
            name="diskLimitOn"
            ref={props.limitOnRef}
            checked={props.limitOn}
            onInput={(event) => props.onLimitOn(event.currentTarget.checked)}
          />
          Limit the disk space torrents use
        </label>
        <div class="add-torrent__row">
          <Field
            label="Disk limit (GB)"
            help="At the limit, downloads pause until you remove a torrent or raise it."
            error={props.error}
            type="text"
            name="diskLimit"
            inputMode="decimal"
            autocomplete="off"
            placeholder="For example 50"
            inputRef={props.limitRef}
            value={props.limitText}
            disabled={!props.limitOn}
            onInput={(event) => props.onLimitText(event.currentTarget.value)}
          />
          <Button variant="primary" type="submit" disabled={props.saving}>
            Save
          </Button>
        </div>
        <p class="settings__saved" role="status">
          {props.saved}
        </p>
      </form>
      {/* Decision #38: files no torrent owns, deleted only when the user
          asks. */}
      <div
        class="settings"
        hidden={leftovers.pending || leftovers.leftovers.length === 0}
      >
        <h3>Leftover files</h3>
        <p class="settings__usage">
          In the downloads folder but not part of any torrent here, for example
          from a torrent removed before a restart. They use disk space but don’t
          count towards the limit.
        </p>
        <ul class="settings__leftovers">
          {leftovers.leftovers.map((leftover) => (
            // Keyed, so a refresh with nothing new keeps focus in the list.
            <LeftoverRow
              key={leftover.name}
              leftover={leftover}
              deleting={props.deleting.has(leftover.name)}
              onDelete={() => props.onDelete(leftover)}
            />
          ))}
        </ul>
        <p class="field__error" role="alert">
          {props.leftoverError}
        </p>
      </div>
    </>
  );
}

// Decision #36: the disk limit, saved on the server for every device. On the
// settings page with the TV address, since both are set once and then rarely
// changed.
export function settingsPanel({
  api,
  confirm,
  now = Date.now,
}: SettingsPanelOptions): SettingsPanel {
  const element = el('section', {
    className: 'settings',
    attrs: { 'aria-labelledby': 'settings-heading' },
  });
  const state: PanelState = {
    usage: '',
    reached: false,
    limitOn: false,
    limitText: '',
    error: null,
    saved: '',
    saving: false,
    leftovers: { pending: false, leftovers: [] },
    deleting: new Set(),
    leftoverError: '',
  };
  // Read on Save, in case the form changed without an input event.
  const limitOnRef = createRef<HTMLInputElement>();
  const limitRef = createRef<HTMLInputElement>();
  let loaded = false;
  let shown = true;
  let lastLoad = -Infinity;
  // Whether the form holds something the user changed and hasn't saved.
  let editing = false;

  function draw(): void {
    element.hidden = !(loaded && shown);
    render(
      <PanelView
        {...state}
        limitOnRef={limitOnRef}
        limitRef={limitRef}
        onLimitOn={(on) =>
          edit({ limitOn: on, ...(on ? {} : { error: null }) })
        }
        onLimitText={(text) => edit({ limitText: text })}
        onSave={() => void save()}
        onDelete={(leftover) => void deleteLeftover(leftover)}
      />,
      element,
    );
  }

  function set(changes: Partial<PanelState>): void {
    Object.assign(state, changes);
    draw();
  }

  function edit(changes: Partial<PanelState>): void {
    editing = true;
    set({ ...changes, saved: '' });
  }

  function update(info: SettingsInfo): void {
    loaded = true;
    set({
      usage: usageText(info),
      reached: info.diskLimitReached,
      ...(editing
        ? {}
        : {
            limitOn: info.diskLimitOn,
            limitText: limitText(info.diskLimit),
            ...(info.diskLimitOn ? {} : { error: null }),
          }),
    });
  }

  function updateLeftovers(info: LeftoversInfo): void {
    set({ leftovers: info });
  }

  async function deleteLeftover({ name, folder }: Leftover): Promise<void> {
    set({ leftoverError: '' });
    const what = folder
      ? `the folder “${name}” and everything in it`
      : `“${name}”`;
    if (!(await confirm(`Delete ${what}? This can’t be undone.`))) return;
    const deleting = (busy: boolean) => {
      const next = new Set(state.deleting);
      if (busy) next.add(name);
      else next.delete(name);
      return next;
    };
    set({ deleting: deleting(true) });
    try {
      await api.deleteLeftover(name);
      const leftovers = await api.getLeftovers();
      set({ leftovers, deleting: deleting(false) });
    } catch (err) {
      set({
        leftoverError: `Couldn’t delete ${name}: ${errorMessage(err, 'something went wrong')}`,
        deleting: deleting(false),
      });
    }
  }

  async function load(): Promise<void> {
    lastLoad = now();
    try {
      update(await api.getSettings());
    } catch {
      // Like the TV address: the status banner already says when the
      // server is down.
      if (!loaded) draw();
      return;
    }
    try {
      updateLeftovers(await api.getLeftovers());
    } catch {
      // The list stays as it was; the next refresh tries again.
    }
  }

  async function save(): Promise<void> {
    const diskLimitOn = limitOnRef.current?.checked ?? state.limitOn;
    const text = limitRef.current?.value ?? state.limitText;
    set({ saved: '', error: null, limitOn: diskLimitOn, limitText: text });
    const diskLimit = parseLimit(text);
    if (diskLimitOn && (diskLimit === undefined || diskLimit === null)) {
      set({
        error: 'Enter a number of gigabytes above 0, or turn the limit off',
      });
      return;
    }
    set({ saving: true });
    try {
      // Off keeps whatever number the server has.
      const info = await api.saveSettings(
        diskLimitOn ? { diskLimitOn, diskLimit } : { diskLimitOn },
      );
      editing = false;
      update(info);
      set({ saved: 'Saved' });
    } catch (err) {
      set({ error: errorMessage(err, 'Couldn’t save') });
    } finally {
      set({ saving: false });
    }
  }

  draw();
  return {
    element,
    update,
    updateLeftovers,
    load,
    refresh() {
      if (shown && now() - lastLoad >= USAGE_REFRESH_MS) void load();
    },
    setShown(value) {
      shown = value;
      draw();
    },
  };
}
