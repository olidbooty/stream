import { type ComponentChild, render } from 'preact';
import type { GalleryEntry } from './entries.js';

export type Theme = 'system' | 'light' | 'dark';

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Decision #30: data-theme on <html> forces a theme; none follows the OS.
export function setTheme(root: HTMLElement, theme: Theme): void {
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
}

function ThemeSwitch({ root }: { root: HTMLElement }) {
  return (
    <fieldset class="gallery__theme">
      <legend>Theme</legend>
      {THEMES.map(({ value, label }) => (
        <label class="gallery__theme-option" key={value}>
          <input
            type="radio"
            name="theme"
            value={value}
            defaultChecked={value === 'system'}
            onChange={() => setTheme(root, value)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

// An entry is a component, or for a page module the element it made.
function Frame({ content }: { content: ComponentChild | HTMLElement }) {
  if (content instanceof HTMLElement) {
    return (
      <div
        class="gallery__frame"
        ref={(frame) => {
          if (frame && content.parentNode !== frame) frame.append(content);
        }}
      />
    );
  }
  return <div class="gallery__frame">{content}</div>;
}

// One entry on its own, in a frame of its own; for tests.
export function renderEntry(entry: GalleryEntry): HTMLElement {
  const host = document.createElement('div');
  render(<Frame content={entry.render()} />, host);
  return host.firstElementChild as HTMLElement;
}

function groups(entries: GalleryEntry[]): Map<string, GalleryEntry[]> {
  const byComponent = new Map<string, GalleryEntry[]>();
  for (const entry of entries) {
    const group = byComponent.get(entry.component) ?? [];
    group.push(entry);
    byComponent.set(entry.component, group);
  }
  return byComponent;
}

function Gallery({
  entries,
  root,
}: {
  entries: GalleryEntry[];
  root: HTMLElement;
}) {
  const byComponent = [...groups(entries)];
  return (
    <>
      <header class="gallery__header">
        <h1>stream components</h1>
        <p class="gallery__intro">
          Every UI component in each of its states, drawn from sample data.
          Nothing here talks to a server.
        </p>
        <ThemeSwitch root={root} />
      </header>
      <nav class="gallery__contents" aria-label="Components">
        <ul>
          {byComponent.map(([component]) => (
            <li key={component}>
              <a href={`#${slug(component)}`}>{component}</a>
            </li>
          ))}
        </ul>
      </nav>
      {byComponent.map(([component, group]) => {
        const id = slug(component);
        return (
          <section class="gallery__section" id={id} key={id}>
            <h2>{component}</h2>
            {group.map((entry) => (
              <figure
                class="gallery__entry"
                id={`${id}--${slug(entry.state)}`}
                key={entry.state}
              >
                <figcaption class="gallery__state">{entry.state}</figcaption>
                <Frame content={entry.render()} />
              </figure>
            ))}
          </section>
        );
      })}
    </>
  );
}

// Every entry in a section per component, in the order given, with a contents
// list and a theme switch. Each state has an id, so it can be linked to.
export function renderGallery(
  app: HTMLElement,
  entries: GalleryEntry[],
  root: HTMLElement = document.documentElement,
): void {
  render(<Gallery entries={entries} root={root} />, app);
}
