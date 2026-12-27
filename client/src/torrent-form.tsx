import { render } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { TorrentSummary } from '../../server/torrents-api.js';
import type { Api } from './api.js';
import { Button } from './ui/button.js';
import { el } from './ui/dom.js';
import { Field, type FieldProps } from './ui/field.js';

export interface TorrentFormOptions {
  api: Pick<Api, 'addMagnet' | 'addTorrentFile'>;
  // Called after a torrent is added, e.g. to refresh the list at once.
  onAdded(torrent: TorrentSummary): void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Something went wrong';
}

interface AddFormProps {
  field: Omit<FieldProps, 'error' | 'inputRef'>;
  submitLabel: string;
  // Starts the add, or returns an error to show for the input as it is.
  submit(input: HTMLInputElement): Promise<TorrentSummary> | string;
  onAdded(torrent: TorrentSummary): void;
}

// One add form: an input, a submit button and a confirmation line. The
// server validates the input and its error message is shown as is.
function AddForm({ field, submitLabel, submit, onAdded }: AddFormProps) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    setDone('');
    setError(null);
    if (!input.current) return;
    const pending = submit(input.current);
    if (typeof pending === 'string') {
      setError(pending);
      return;
    }
    setBusy(true);
    try {
      const torrent = await pending;
      form.reset();
      setDone(`Added ${torrent.name ?? torrent.infoHash}`);
      onAdded(torrent);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form class="add-torrent__form" noValidate onSubmit={onSubmit}>
      <div class="add-torrent__row">
        <Field {...field} inputRef={input} error={error} />
        <Button variant="primary" type="submit" disabled={busy}>
          {submitLabel}
        </Button>
      </div>
      <p class="add-torrent__done" role="status">
        {done}
      </p>
    </form>
  );
}

function TorrentForm({ api, onAdded }: TorrentFormOptions) {
  return (
    <>
      <h2 id="add-heading">Add a torrent</h2>
      <AddForm
        field={{
          label: 'Magnet link',
          type: 'text',
          name: 'magnet',
          autocomplete: 'off',
          spellcheck: false,
          placeholder: 'magnet:?xt=urn:btih:…',
        }}
        submitLabel="Add magnet"
        submit={(input) => {
          const value = input.value.trim();
          return value ? api.addMagnet(value) : 'Paste a magnet link first';
        }}
        onAdded={onAdded}
      />
      <AddForm
        field={{
          label: '.torrent file',
          type: 'file',
          name: 'torrent',
          accept: '.torrent,application/x-bittorrent',
          help: 'Up to 10 MB.',
        }}
        submitLabel="Upload"
        submit={(input) => {
          const chosen = input.files?.[0];
          return chosen
            ? api.addTorrentFile(chosen)
            : 'Choose a .torrent file first';
        }}
        onAdded={onAdded}
      />
    </>
  );
}

export function torrentForm(options: TorrentFormOptions): HTMLElement {
  const element = el('section', {
    className: 'add-torrent',
    attrs: { 'aria-labelledby': 'add-heading' },
  });
  render(<TorrentForm {...options} />, element);
  return element;
}
