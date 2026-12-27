import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useUniqueId } from './dom.js';

export interface MenuItem {
  label: string;
  value: string;
}

export interface PlayerMenuProps {
  // The button's name, such as "Subtitles".
  label: string;
  // What the button shows: an icon, or the current speed.
  children: ComponentChildren;
  items: MenuItem[];
  // The value that is checked.
  value: string;
  onSelect(value: string): void;
  // The gallery shows it open.
  initiallyOpen?: boolean;
}

// A menu button (step 3.7), the WAI-ARIA pattern: the button opens a menu of
// radio items with the checked one focused; Up/Down, Home and End move,
// Enter or Space picks, Escape and Tab close it, and focus goes back to the
// button.
export function PlayerMenu({
  label,
  children,
  items,
  value,
  onSelect,
  initiallyOpen = false,
}: PlayerMenuProps) {
  const [open, setOpen] = useState(initiallyOpen);
  const menuId = useUniqueId('menu');
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Whether opening should focus the checked item: not for the gallery.
  const focusOnOpen = useRef(false);

  const itemsIn = () =>
    Array.from(
      list.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ??
        [],
    );

  // Before the next paint, so a key pressed straight after the click goes
  // to the menu.
  useLayoutEffect(() => {
    if (!open || !focusOnOpen.current) return;
    const all = itemsIn();
    (all.find((item) => item.dataset.value === value) ?? all[0])?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // A click anywhere else closes it.
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const all = itemsIn();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => all[(to + all.length) % all.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1);
        break;
      case 'ArrowUp':
        move(at - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(all.length - 1);
        break;
      case 'Escape':
        close(true);
        break;
      case 'Tab':
        setOpen(false);
        return;
      default:
        return;
    }
    event.preventDefault();
    // Not the player's own keys too.
    event.stopPropagation();
  };

  return (
    <div class="player-menu" ref={root}>
      <button
        ref={button}
        type="button"
        class="player-controls__button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => {
          focusOnOpen.current = true;
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            focusOnOpen.current = true;
            setOpen(true);
          }
        }}
      >
        {children}
      </button>
      <div
        ref={list}
        id={menuId}
        class="player-menu__list"
        role="menu"
        aria-label={label}
        hidden={!open}
        onKeyDown={onKeyDown}
      >
        {items.map((item) => (
          <div
            key={item.value}
            role="menuitemradio"
            class="player-menu__item"
            aria-checked={item.value === value}
            tabIndex={-1}
            data-value={item.value}
            onClick={() => {
              onSelect(item.value);
              close(true);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                onSelect(item.value);
                close(true);
              }
            }}
          >
            {item.label}
          </div>
        ))}
      </div>
    </div>
  );
}
