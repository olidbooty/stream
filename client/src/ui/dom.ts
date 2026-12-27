import { useState } from 'preact/hooks';

export interface ElementProps {
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
}

// The root element of a page module, such as the torrent list's <section>.
// The module hands it to main.ts once and Preact renders what is inside it,
// so the page has no wrapper elements the styles don't know about.
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  { className, text, attrs }: ElementProps = {},
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      element.setAttribute(name, value);
    }
  }
  return element;
}

let nextId = 0;

// Unique ids for label/aria wiring within the page.
export function uniqueId(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

// The same, kept for the life of a component. Not Preact's useId(), whose
// ids repeat across the page's separate render roots.
export function useUniqueId(prefix: string): string {
  const [id] = useState(() => uniqueId(prefix));
  return id;
}
