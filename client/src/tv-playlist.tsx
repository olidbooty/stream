import { render } from 'preact';
import type { Api } from './api.js';
import { Button } from './ui/button.js';
import { el } from './ui/dom.js';

export interface TvPlaylistOptions {
  // saveSettings turns the DLNA server on and off (step 3.12).
  api: Pick<Api, 'getTv' | 'saveSettings'>;
  // navigator.clipboard, which only exists on secure pages such as
  // localhost. Without it the address is still there to select.
  clipboard?: Pick<Clipboard, 'writeText'>;
}

export interface TvPlaylist {
  element: HTMLElement;
  // Shows the playlist address: the first one to try, then any others; and,
  // unless HOST keeps it off the network, the DLNA server's name in VLC's
  // Local network list with a switch to turn it on and off.
  update(
    playlistUrls: string[],
    dlnaName?: string | null,
    dlnaOn?: boolean,
  ): void;
  // Asks the server for the addresses; hidden if it can't answer.
  load(): Promise<void>;
  // Shown with the settings page, once there is something to show.
  setShown(shown: boolean): void;
}

interface TvState {
  playlistUrls: string[];
  dlnaName: string | null;
  dlnaOn: boolean;
  // While the switch's change is being saved.
  saving: boolean;
  dlnaError: string | null;
  copied: string;
}

interface TvViewProps extends TvState {
  canCopy: boolean;
  onCopy(): void;
  onDlnaChange(on: boolean): void;
}

function TvView({
  playlistUrls,
  dlnaName,
  dlnaOn,
  saving,
  dlnaError,
  copied,
  canCopy,
  onCopy,
  onDlnaChange,
}: TvViewProps) {
  const [first, ...rest] = playlistUrls;
  return (
    <>
      <h2 id="tv-playlist-heading">Watch on TV</h2>
      <div class="tv-playlist__found" hidden={!first}>
        <div class="tv-playlist__dlna-group" hidden={!dlnaName}>
          <p class="tv-playlist__dlna">
            {dlnaOn
              ? `In VLC on your TV, open Browse, then Local network, then “${dlnaName}”. Each torrent is a folder of its videos, and their subtitles are in VLC’s subtitles menu.`
              : `Turn this on to browse each torrent as a folder in VLC on your TV, under Browse, then Local network, then “${dlnaName}”, with subtitles.`}
          </p>
          <label class="settings__switch">
            <input
              type="checkbox"
              name="dlnaOn"
              checked={dlnaOn}
              disabled={saving}
              onChange={(event) => onDlnaChange(event.currentTarget.checked)}
            />
            Show this computer in VLC’s Local network (DLNA)
          </label>
          <p class="field__error" role="alert" hidden={dlnaError === null}>
            {dlnaError ?? ''}
          </p>
        </div>
        <p>
          {`${dlnaName && dlnaOn ? 'Or, if it isn’t listed there, choose' : 'In VLC on your TV, choose'} Stream (Network Stream in some versions), enter this address and save it as a favourite. It lists every video here, including ones added later.`}
        </p>
        <div class="tv-playlist__row">
          <code class="tv-playlist__address">{first ?? ''}</code>
          <Button hidden={!canCopy} onClick={onCopy}>
            Copy
          </Button>
          <span class="tv-playlist__copied" role="status">
            {copied}
          </span>
        </div>
        <p class="tv-playlist__note" hidden={rest.length === 0}>
          {`If the TV can’t open it, try ${rest.join(' or ')}.`}
        </p>
        <p class="tv-playlist__note">
          VLC can’t load subtitles from a playlist, so videos play without them
          there.
        </p>
      </div>
      <p hidden={Boolean(first)}>
        This computer has no network address another device can reach, so the TV
        can’t connect yet. Check it is on your home network, then reload.
      </p>
    </>
  );
}

// Step 3.11: the /tv.m3u address to save in VLC on a TV once. On the settings
// page, since it is set up once and then rarely needed. From 3.12 it first
// says where VLC finds the DLNA server, which needs no typing.
export function tvPlaylist({ api, clipboard }: TvPlaylistOptions): TvPlaylist {
  const element = el('section', {
    className: 'tv-playlist',
    attrs: { 'aria-labelledby': 'tv-playlist-heading' },
  });
  const state: TvState = {
    playlistUrls: [],
    dlnaName: null,
    dlnaOn: false,
    saving: false,
    dlnaError: null,
    copied: '',
  };
  let loaded = false;
  let shown = true;

  function draw(): void {
    element.hidden = !(loaded && shown);
    render(
      <TvView
        {...state}
        canCopy={Boolean(clipboard)}
        onCopy={copy}
        onDlnaChange={(on) => void changeDlna(on)}
      />,
      element,
    );
  }

  function set(changes: Partial<TvState>): void {
    Object.assign(state, changes);
    draw();
  }

  function copy(): void {
    clipboard?.writeText(state.playlistUrls[0] ?? '').then(
      () => set({ copied: 'Copied' }),
      () => set({ copied: 'Select the address to copy it' }),
    );
  }

  async function changeDlna(on: boolean): Promise<void> {
    set({ dlnaOn: on, dlnaError: null, saving: true });
    try {
      set({ dlnaOn: (await api.saveSettings({ dlnaOn: on })).dlnaOn });
    } catch (err) {
      set({
        dlnaOn: !on,
        dlnaError:
          err instanceof Error ? err.message : 'Couldn’t change the setting',
      });
    } finally {
      set({ saving: false });
    }
  }

  function update(
    playlistUrls: string[],
    dlnaName: string | null = null,
    dlnaOn = false,
  ): void {
    loaded = true;
    set({ playlistUrls, dlnaName, dlnaOn, copied: '' });
  }

  draw();
  return {
    element,
    update,
    async load() {
      try {
        const { playlistUrls, dlnaName, dlnaOn } = await api.getTv();
        update(playlistUrls, dlnaName, dlnaOn);
      } catch {
        // Not worth an error: the TV address is optional, and the status
        // banner already says when the server is down.
        loaded = false;
        draw();
      }
    },
    setShown(value) {
      shown = value;
      draw();
    },
  };
}
