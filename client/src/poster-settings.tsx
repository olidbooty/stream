import { render } from 'preact';
import type { PostersStatus } from '../../server/posters.js';
import type { Api } from './api.js';
import { Button } from './ui/button.js';
import { el } from './ui/dom.js';
import { Field } from './ui/field.js';

// Where the owner gets a free TMDB key (Decision #50).
export const TMDB_KEY_PAGE = 'https://www.themoviedb.org/settings/api';

export interface PosterSettingsOptions {
  api: Pick<
    Api,
    'getPosters' | 'savePosterKey' | 'removePosterKey' | 'saveSettings'
  >;
}

export interface PosterSettings {
  element: HTMLElement;
  load(): Promise<void>;
  setShown(shown: boolean): void;
  // For the gallery and tests: what the server would answer.
  show(status: PostersStatus): void;
}

interface State {
  status: PostersStatus | null;
  key: string;
  saving: boolean;
  error: string | null;
  saved: string;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

// What the key line says.
export function keyText(status: PostersStatus): string {
  switch (status.key) {
    case 'saved':
      return '✓ TMDB key saved. Films and shows get posters from TMDB.';
    case 'env':
      return '✓ TMDB key set by TMDB_KEY when stream started. Films and shows get posters from TMDB.';
    default:
      return 'No TMDB key yet, so only shows get posters, from TVmaze.';
  }
}

interface ViewProps extends State {
  status: PostersStatus;
  onOn(on: boolean): void;
  onKey(key: string): void;
  onSave(): void;
  onRemove(): void;
}

function View(props: ViewProps) {
  const { status } = props;
  return (
    <>
      <h2 id="poster-settings-heading">Posters</h2>
      <label class="settings__switch">
        <input
          type="checkbox"
          name="postersOn"
          checked={status.on}
          disabled={props.saving}
          onChange={(event) => props.onOn(event.currentTarget.checked)}
        />
        Show posters in search results
      </label>
      <p class="settings__usage">
        Results are grouped by film or show. To find each poster, stream sends
        the film or show’s name and year to TVmaze, and to TMDB once it has a
        key. Search works the same without them.
      </p>
      <p class="settings__usage" role="status">
        {keyText(status)}
      </p>
      {status.key === null ? (
        <form
          class="add-torrent__form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            props.onSave();
          }}
        >
          <p class="settings__usage">
            For film posters, get a free key at{' '}
            <a href={TMDB_KEY_PAGE} target="_blank" rel="noreferrer">
              themoviedb.org/settings/api
            </a>{' '}
            and paste its API Read Access Token here. It stays on this computer
            and is never shown again.
          </p>
          <div class="add-torrent__row">
            <Field
              label="TMDB key"
              type="password"
              name="tmdbKey"
              autocomplete="off"
              spellcheck={false}
              value={props.key}
              error={props.error}
              onInput={(event) => props.onKey(event.currentTarget.value)}
            />
            <Button
              variant="primary"
              type="submit"
              disabled={props.saving || !props.key.trim()}
            >
              {props.saving ? 'Checking…' : 'Save key'}
            </Button>
          </div>
        </form>
      ) : (
        status.key === 'saved' && (
          <div>
            <Button disabled={props.saving} onClick={props.onRemove}>
              Remove key
            </Button>
          </div>
        )
      )}
      <p
        class="field__error"
        role="alert"
        hidden={status.key === null || !props.error}
      >
        {props.error ?? ''}
      </p>
      <p class="settings__saved" role="status">
        {props.saved}
      </p>
      <p class="settings__usage">
        {status.credit} Show posters without a key come from TVmaze.
      </p>
    </>
  );
}

// Step 6.9 (Decision #50): posters on or off and the TMDB key, on the
// settings page under Search. The key is sent once and never read back.
export function posterSettings({ api }: PosterSettingsOptions): PosterSettings {
  const element = el('section', {
    className: 'settings poster-settings',
    attrs: { 'aria-labelledby': 'poster-settings-heading' },
  });
  const state: State = {
    status: null,
    key: '',
    saving: false,
    error: null,
    saved: '',
  };
  let shown = true;

  function draw(): void {
    const { status } = state;
    element.hidden = !(status && shown);
    if (!status) return;
    render(
      <View
        {...state}
        status={status}
        onOn={(on) => void setOn(on)}
        onKey={(key) => set({ key, error: null, saved: '' })}
        onSave={() => void saveKey()}
        onRemove={() => void removeKey()}
      />,
      element,
    );
  }

  function set(changes: Partial<State>): void {
    Object.assign(state, changes);
    draw();
  }

  async function setOn(on: boolean): Promise<void> {
    if (!state.status) return;
    set({ saving: true, error: null, status: { ...state.status, on } });
    try {
      const settings = await api.saveSettings({ postersOn: on });
      set({ status: { ...state.status, on: settings.postersOn } });
    } catch (err) {
      set({
        status: { ...state.status, on: !on },
        error: errorMessage(err, 'Couldn’t save'),
      });
    } finally {
      set({ saving: false });
    }
  }

  async function saveKey(): Promise<void> {
    const key = state.key.trim();
    if (!key) return;
    set({ saving: true, error: null, saved: '' });
    try {
      const status = await api.savePosterKey(key);
      set({ status, key: '', saved: 'Key saved.' });
    } catch (err) {
      set({ error: errorMessage(err, 'Couldn’t save the key') });
    } finally {
      set({ saving: false });
    }
  }

  async function removeKey(): Promise<void> {
    set({ saving: true, error: null, saved: '' });
    try {
      set({ status: await api.removePosterKey(), saved: 'Key removed.' });
    } catch (err) {
      set({ error: errorMessage(err, 'Couldn’t remove the key') });
    } finally {
      set({ saving: false });
    }
  }

  draw();
  return {
    element,
    async load() {
      try {
        set({ status: await api.getPosters() });
      } catch {
        // The status banner already says when the server is down.
        draw();
      }
    },
    setShown(value) {
      shown = value;
      draw();
    },
    show(status) {
      set({ status });
    },
  };
}
