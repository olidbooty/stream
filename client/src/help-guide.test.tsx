import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HELP_SECTIONS,
  HELP_SEEN_KEY,
  HelpGuide,
  isHelpShortcut,
  type SeenStorage,
} from './help-guide.js';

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

const hosts: HTMLElement[] = [];

afterEach(() => {
  // Unmounted, so no guide is left listening for "?".
  for (const host of hosts.splice(0)) render(null, host);
  document.body.replaceChildren();
});

// The Help button and its dialog, as the page header renders them.
function helpGuide(storage: SeenStorage | null = null) {
  const host = document.createElement('div');
  hosts.push(host);
  document.body.append(host);
  render(<HelpGuide storage={storage} />, host);
  const dialogs = document.querySelectorAll<HTMLDialogElement>('dialog');
  return {
    button: host.querySelector('button') as HTMLButtonElement,
    dialog: dialogs[dialogs.length - 1],
  };
}

function pressKey(key: string, target: EventTarget = document.body) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe('HelpGuide', () => {
  it('opens from the Help button and closes from it again', () => {
    const guide = helpGuide();
    expect(guide.button.textContent).toBe('Help');
    expect(guide.button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(guide.button.getAttribute('aria-expanded')).toBe('false');
    expect(guide.dialog.open).toBe(false);

    guide.button.click();
    expect(guide.dialog.open).toBe(true);
    expect(guide.dialog.isConnected).toBe(true);
    expect(guide.button.getAttribute('aria-expanded')).toBe('true');

    guide.button.click();
    expect(guide.dialog.open).toBe(false);
    expect(guide.button.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows every section, named by its title, with Close focused', () => {
    const guide = helpGuide();
    guide.button.click();
    const headings = Array.from(
      guide.dialog.querySelectorAll('h3'),
      (h) => h.textContent,
    );
    expect(headings).toEqual(HELP_SECTIONS.map((s) => s.heading));
    const title = document.getElementById(
      guide.dialog.getAttribute('aria-labelledby')!,
    );
    expect(title?.textContent).toBe('How to use stream');
    expect(document.activeElement?.textContent).toBe('Close');
  });

  it('closes with Close and with a click on the backdrop, not inside', () => {
    const guide = helpGuide();
    guide.button.click();
    guide.dialog.querySelector('li')!.click();
    expect(guide.dialog.open).toBe(true);

    guide.dialog.click();
    expect(guide.dialog.open).toBe(false);

    guide.button.click();
    (document.activeElement as HTMLButtonElement).click();
    expect(guide.dialog.open).toBe(false);
  });

  it('resets the Help button when Escape closes the dialog', () => {
    const guide = helpGuide();
    guide.button.click();
    guide.dialog.close();
    expect(guide.button.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens and closes with ?, but not while typing', async () => {
    const guide = helpGuide();
    // The listener is added after the first paint.
    await new Promise((resolve) => setTimeout(resolve, 50));
    pressKey('?');
    expect(guide.dialog.open).toBe(true);
    pressKey('?');
    expect(guide.dialog.open).toBe(false);
    const input = document.createElement('input');
    document.body.append(input);
    pressKey('?', input);
    expect(guide.dialog.open).toBe(false);
  });

  it('opens on the first visit only', () => {
    const storage = memoryStorage();
    const first = helpGuide(storage);
    expect(first.dialog.open).toBe(true);
    expect(storage.values.get(HELP_SEEN_KEY)).toBe('1');
    first.dialog.close();

    const second = helpGuide(storage);
    expect(second.dialog.open).toBe(false);
  });

  it('stays closed when storage is missing or blocked', () => {
    expect(helpGuide(null).dialog.open).toBe(false);
    const blocked = helpGuide({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {},
    });
    expect(blocked.dialog.open).toBe(false);
  });
});

describe('isHelpShortcut', () => {
  function press(target: HTMLElement, init: KeyboardEventInit): boolean {
    document.body.append(target);
    let result = false;
    target.addEventListener('keydown', (event) => {
      result = isHelpShortcut(event);
    });
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, ...init }),
    );
    return result;
  }

  it('is ? outside a field', () => {
    expect(press(document.createElement('div'), { key: '?' })).toBe(true);
    expect(press(document.createElement('button'), { key: '?' })).toBe(true);
  });

  it('is not ? while typing, with a modifier, or another key', () => {
    expect(press(document.createElement('input'), { key: '?' })).toBe(false);
    expect(press(document.createElement('textarea'), { key: '?' })).toBe(false);
    expect(
      press(document.createElement('div'), { key: '?', ctrlKey: true }),
    ).toBe(false);
    expect(press(document.createElement('div'), { key: 'h' })).toBe(false);
  });
});
