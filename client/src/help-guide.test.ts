import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HELP_SECTIONS,
  HELP_SEEN_KEY,
  helpGuide,
  isHelpShortcut,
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

afterEach(() => {
  document.body.replaceChildren();
});

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe('helpGuide', () => {
  it('opens from the Help button and closes from it again', () => {
    const guide = helpGuide(document.body);
    document.body.append(guide.button);
    expect(guide.button.textContent).toBe('Help');
    expect(guide.button.getAttribute('aria-expanded')).toBe('false');

    guide.button.click();
    expect(guide.dialog.open).toBe(true);
    expect(guide.dialog.isConnected).toBe(true);
    expect(guide.button.getAttribute('aria-expanded')).toBe('true');

    guide.button.click();
    expect(guide.dialog.open).toBe(false);
    expect(guide.button.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows every section, named by its title, with Close focused', () => {
    const guide = helpGuide(document.body);
    guide.open();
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
    const guide = helpGuide(document.body);
    guide.open();
    guide.dialog.querySelector('li')!.click();
    expect(guide.dialog.open).toBe(true);

    guide.dialog.click();
    expect(guide.dialog.open).toBe(false);

    guide.open();
    (document.activeElement as HTMLButtonElement).click();
    expect(guide.dialog.open).toBe(false);
  });

  it('resets the Help button when Escape closes the dialog', () => {
    const guide = helpGuide(document.body);
    guide.open();
    guide.dialog.close();
    expect(guide.button.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens on the first visit only', () => {
    const storage = memoryStorage();
    const first = helpGuide(document.body);
    first.openOnFirstVisit(storage);
    expect(first.dialog.open).toBe(true);
    expect(storage.values.get(HELP_SEEN_KEY)).toBe('1');

    const second = helpGuide(document.body);
    second.openOnFirstVisit(storage);
    expect(second.dialog.open).toBe(false);
  });

  it('stays closed when storage is missing or blocked', () => {
    const guide = helpGuide(document.body);
    guide.openOnFirstVisit(null);
    guide.openOnFirstVisit({
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {},
    });
    expect(guide.dialog.open).toBe(false);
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
